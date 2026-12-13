import {bindConsultationProfile,currentProfileBinding} from './profile_binding.mjs';
import {isUserProfile,latestProfileChoices,profileChoiceMessage} from './profile_choices.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createProfileLibrary,profileHash} from './profile_library.mjs';
import {profileEntities,profileDeltaPrompt,profileDeltaReviewPrompt,applyProfileDelta} from './profile_delta.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';
import {redactMatchingResume,validateMatchingProfile,matchingProfilePrompt,exactSourceQuote} from './resume_matching_contract.mjs';
import {redactProfileMessage} from './resume_matching_memory.mjs';
import {hasProfileSkill} from './profile_edit_contract.mjs';
import {resolveProfileReference} from './profile_reference.mjs';
import {chooseProfilePolicy,qualificationsChanged,explicitPolicyChange,mentionedPolicyFields,policySummary,policyPreview,policyQuery,validateSavedProfilePolicy} from './profile_matching_policy.mjs';
const zero=()=>({input:0,output:0,requests:0,estimate:0,unknown:0});
export function profileEvidenceFeedback(value,pool,error){
 const invalid=[];for(const field of ['skills','projects','business_experience'])for(const [index,item] of (Array.isArray(value?.[field])?value[field]:[]).entries())if(!exactSourceQuote(pool,item.evidence))invalid.push({field,index,name:item.name,evidence:item.evidence});
 return {error,invalid_evidence:invalid,instruction:'仅修正这些证据字段为evidence_pool中的一段连续原文。不得跨文件或跨标题拼接，不得省略中间文字。可选较短的代表性原文；保留已核实的技能和职责，原始资料会完整保存。'};
}
// Derived search hints are bounded independently of the preserved factual fields.
export function boundProfileSearchHint(value){
 if(typeof value?.matching_query!=='string'||value.matching_query.length<=220)return null;
 const original=value.matching_query;
 let prefix='';for(const c of original){if(prefix.length+c.length>220)break;prefix+=c;}
 value.matching_query=prefix;
 return {field:'matching_query',original,value:value.matching_query,reason:'derived_search_hint_length',factsChanged:false};
}
export function createProfilePreparation({directory,dataDir,modelFactory,legacy,now,matchingPolicies=false}){
 const library=createProfileLibrary({directory,now});let migrating;
 async function migrate(){
  if(!migrating)migrating=(async()=>{for(const entry of await legacy.list()){
   if((await library.list()).some(p=>p.legacy_session===entry.sessionId))continue;
   const p=await legacy.current(entry.id).catch(()=>null);if(!p?.profile)continue;
   await library.create({name:entry.role+'版',role:entry.role,profile:p.profile,message:'接入原有成功画像',sources:[{kind:'legacy',run_id:p.baseRunId,version:p.version}],legacySession:entry.sessionId});
  }})().catch(e=>{migrating=null;throw e;});return migrating;
 }
 async function catalog(){await migrate();return (await library.list()).filter(isUserProfile);}
 async function prepare({state,selection={},body,referenceMessage=body.message,role='',requests=[],ifMissingSkill,signal,requestId=randomUUID()}){
  const w=state.workspace??={},steps=[];let usage=zero(),current=null;
  const profiles=await catalog();
  if(!w.profileId&&w.matchingId){const session=await legacy.session(w.matchingId).catch(()=>null),old=profiles.find(p=>p.legacy_session===session);if(old){w.profileId=old.profile_id;w.profileVersion=old.current_version;}}
  if(selection.action==='list'){const choices=latestProfileChoices(profiles);return {status:'ready',profiles:choices,steps:[{tool:'list_profiles',status:'completed',count:choices.length}],usage,message:profileChoiceMessage(choices,{list:true})};}
  let action=selection.action||'auto',id=selection.profile_id,version=selection.version||'current';
  let reference=selection.reference?.trim();
  if(action!=='create'&&id&&!profiles.some(p=>p.profile_id===id))throw Error('所选画像不属于当前画像目录');
  if(profiles.length&&action!=='create'&&(reference||body.resume==null&&['auto','select','read'].includes(action))){
   const model=modelFactory({dataDir,runtimeDir:path.join(directory,'profile-preparations',requestId,'reference')});
   try{
    const resolved=await resolveProfileReference(model,{message:redactProfileMessage(referenceMessage),profiles,currentId:profiles.some(p=>p.profile_id===w.profileId)?w.profileId:null,binding:currentProfileBinding(state,profiles),reference,selectedId:id,signal});
    steps.push({tool:'resolve_profile_reference',status:resolved.kind==='missing'||resolved.kind==='ambiguous'?'clarification':'completed',resolution:resolved.kind,reference:resolved.reference,profile_ids:resolved.profile_ids});
    usage=(await model.status()).usage;
    if(resolved.kind==='missing')return {status:'clarification',usage,steps,message:'没有找到你指定的简历。请上传该简历，或补充技能、经历和学历等个人信息。'};
    if(resolved.kind==='ambiguous'){
      const candidates=profiles.filter(p=>resolved.profile_ids.includes(p.profile_id));
      return {status:'clarification',usage,steps,candidates,message:profileChoiceMessage(candidates)};
    }
    if(resolved.kind==='matched'){id=resolved.profile_ids[0];reference=undefined;}
   }catch(error){if(signal?.aborted)throw error;usage=(await model.status()).usage;return {status:'clarification',usage,steps:[...steps,{tool:'resolve_profile_reference',status:'failed',error:error.message}],message:'暂时无法核实你指定的简历，请选择已有资料或重新上传。'};}
  }
  if(action!=='create'){
   if(id&&!profiles.some(p=>p.profile_id===id))throw Error('所选画像不属于当前画像目录');
   if(reference&&!profiles.length)return {status:'clarification',usage,steps:[...steps,{tool:'resolve_profile',status:'clarification',reason:'reference_missing'}],message:'没有找到你指定的简历。请上传该简历，或补充技能、经历和学历等个人信息。'};
   id??=profiles.some(p=>p.profile_id===w.profileId)?w.profileId:undefined;
   if(!id&&profiles.length===1&&body.resume==null)id=profiles[0].profile_id;
   if(!id&&profiles.length>1&&body.resume==null)return {status:'clarification',candidates:latestProfileChoices(profiles),usage,steps:[{tool:'resolve_profile',status:'clarification'}],message:profileChoiceMessage(latestProfileChoices(profiles))};
   if(id){current=await library.get(id,version);steps.push({tool:'read_profile',status:'completed',profile_id:id,version:current.version});}
  }
  const message=redactProfileMessage(body.message),documents=body.resume!=null?redactMatchingResume(body.resume,body.filename||'',{minLength:1,maxLength:60000}):'';
  if(action==='auto')action=documents?(current?'merge':'create'):'select';
  if(action==='update'&&documents)action='merge';
  if(['select','read'].includes(action)){
   if(!current)return {status:'clarification',usage,steps,message:'请先上传简历或粘贴经历，建立人才画像。'};
  }else{
   if(action!=='create'&&!current)return {status:'clarification',usage,steps,message:'请先选择要更新的画像；尚未写入新材料。'};
   if(action!=='create'&&current.version!==current.current_version)return {status:'clarification',usage,steps,current,message:'本次选中的是历史版本；请明确修改当前版本，或先明确恢复哪个版本。尚未写入。'};
   const dir=path.join(directory,'profile-preparations',requestId);await fs.mkdir(dir,{recursive:true});
   const model=modelFactory({dataDir,runtimeDir:path.join(dir,'deepseek')});
   const source={id:randomUUID(),kind:documents?'document':'message',name:body.filename||'本轮资料',text:documents||message,message,createdAt:new Date().toISOString()};
   source.material_ids=(body.attachments||[]).map(a=>a.materialId).filter(id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id));
   await writeJsonAtomic(path.join(dir,'input.json'),{action,profile_id:current?.profile_id,base_version:current?.version,message,source});
   try{
    let profile,changes=[];
    if(['create','replace'].includes(action)){
     if(!documents)throw Error('请上传或粘贴本次完整简历，尚未建立或替换画像');
     let feedback;
     for(let pass=0;pass<2;pass++){
      const parsed=await model.request(matchingProfilePrompt,{resume:documents,target_role:selection.role||role||current?.target_role||'个人能力',...(feedback?{validation_feedback:feedback}:{})},{signal,maxTokens:7000});
      const bounded=boundProfileSearchHint(parsed);
      if(bounded)await writeJsonAtomic(path.join(dir,'search-hint-bound-'+pass+'.json'),bounded);
      try{profile=profileEntities(validateMatchingProfile(parsed,documents),requestId);break;}
      catch(error){await writeJsonAtomic(path.join(dir,'profile-validation-'+pass+'.json'),{error:error.message});if(pass)throw error;feedback={...profileEvidenceFeedback(parsed,documents,error.message),instruction:'仅修正结构或原文证据错误。matching_query必须80至140字且最多220字符，summary最多1500字符，query_facets恰好4项且每项最多400字符。保留原文有依据的技能和项目，返回完整有效JSON。'};}
     }
     if(matchingPolicies){
      profile.matching_policy=await chooseProfilePolicy(model,{text:documents+'\n'+message,message,signal});
      const prior=action==='replace'?current?.profile.matching_policy:null;
      if(prior){
       validateSavedProfilePolicy(prior);let explicit=false;
       for(const [field,selection] of Object.entries(prior.fields))if(selection.origin==='user'){profile.matching_policy.fields[field]=structuredClone(selection);explicit=true;}
       if(explicit)profile.matching_policy.combination=prior.combination;
       for(const field of ['regions','role_regions','role_region_exclusions'])if(prior[field])profile.matching_policy[field]=structuredClone(prior[field]);
      }
     }
    }else if(['merge','update'].includes(action)){
     if(ifMissingSkill&&hasProfileSkill(current.profile,ifMissingSkill))return {status:'ready',current,usage,steps,message:`画像中已记录 ${ifMissingSkill}，没有重复添加。`};
     const sourceText=[documents,message].filter(Boolean).join('\n\n'),baseline=profileEntities(current.profile,current.profile_id);let feedback,applied;
     for(let pass=0;pass<2;pass++){
      const raw=await model.request(profileDeltaPrompt,{current_profile:baseline,message,documents,requests,source_text:sourceText,...(feedback?{validation_feedback:feedback}:{})},{signal,maxTokens:6000,repairStringControls:true});
      try{
       applied=applyProfileDelta(baseline,raw,{seed:current.profile_id,sourceText,draftId:requestId});
       const review=await model.request(profileDeltaReviewPrompt,{message,documents,requests,current_profile:baseline,candidate_profile:applied.profile,changes:applied.preview},{signal,maxTokens:1600});
       await writeJsonAtomic(path.join(dir,'delta-'+pass+'.json'),{raw,review});
       if(review.complete!==true||review.consistent!==true||review.preserved!==true)throw Error('局部修改未通过核验：'+JSON.stringify(review.issues||[]));
       break;
      }catch(error){if(pass)throw error;feedback={error:error.message,instruction:'只修正局部changes，不得返回全量画像。'};}
     }
     usage=(await model.status()).usage;
     if(matchingPolicies&&qualificationsChanged(sourceText)){
      const policy=await chooseProfilePolicy(model,{text:sourceText,message,current:baseline.matching_policy||null,signal});
      const preview=policyPreview(baseline.matching_policy,policy,message);
      applied.profile.matching_policy=policy;applied.preview.push(...preview);applied.changes.push(...preview);
      usage=(await model.status()).usage;
     }
     if(!applied.changes.length)return {status:'ready',current,usage,steps,message:'本轮材料已在画像中记录，无需重复修改。'};
     const draft={id:requestId,profile_id:current.profile_id,profile_name:current.name,base_version:current.version,base_revision:current.revision,base_hash:current.hash,candidate:applied.profile,candidate_hash:profileHash(applied.profile),changes:applied.changes,preview:applied.preview,source,message,usage};
     await writeJsonAtomic(path.join(dir,'draft.json'),draft);
     steps.push({tool:'prepare_profile_delta',status:'pending_confirmation',profile_id:current.profile_id,base_version:current.version,changes:applied.preview});
     return {status:'pending_confirmation',current,draft,usage,steps,message:`已准备「${current.name}」的局部修改，请查看确认卡片。确认前画像保持 v${current.revision}，不会启动依赖新画像的匹配。`};
    }else throw Error('不支持的画像准备操作');
    signal?.throwIfAborted();usage=(await model.status()).usage;
    current=action==='create'?await library.create({name:selection.name||((selection.role||role)?(selection.role||role)+'版':'个人能力画像'),role:selection.role||role,profile,sources:[source],message,requestId}):await library.commit({id:current.profile_id,baseVersion:current.version,profile,sources:action==='replace'?[source]:[...current.sources,source],changes,message,requestId});
    steps.push({tool:action==='create'?'create_profile':action==='replace'?'replace_profile':'update_profile',status:'completed',profile_id:current.profile_id,version:current.version,changes});
    await writeJsonAtomic(path.join(dir,'result.json'),{status:'completed',profile_id:current.profile_id,version:current.version,usage});
   }catch(e){usage=(await model.status()).usage;steps.push({tool:action+'_profile',status:'failed',error:e.message});return {status:'failed',current,usage,steps,message:`本轮新材料尚未生效：${e.message}。${current?'原有效画像保留，未按旧画像继续匹配。':'尚未建立画像，未开始匹配。'}`};}
  }
  if(action!=='read')bindConsultationProfile(state,current,{source:'conversation',versionMode:version==='current'?'current':'pinned'});
  return {status:'ready',current,usage,steps,message:`已${action==='read'?'读取':action==='create'?'新建':action==='replace'?'替换':action==='merge'||action==='update'?'更新':'选用'}「${current.name}」v${current.revision}。${current.version!==current.current_version?'本次使用历史版本，当前版本未改变。':''}`,changed:['create','replace','merge','update'].includes(action)};
 }
 async function commitDraft(draft){
  if(profileHash(draft.candidate)!==draft.candidate_hash)throw Error('修改草稿校验失败，未保存');
  const base=await library.get(draft.profile_id,draft.base_version);
  if(base.hash!==draft.base_hash)throw Error('基础画像校验失败，未保存');
  return library.commit({id:draft.profile_id,baseVersion:draft.base_version,profile:draft.candidate,sources:[...base.sources,draft.source],changes:draft.changes,message:draft.message,requestId:draft.id});
 }
 async function prepareMatchingPolicy({current,body,targets=[],signal,requestId,skipChoice=false}){
  if(!matchingPolicies||!current)return {current,usage:zero(),targets};
  const before=current.profile.matching_policy;let policy=before?structuredClone(validateSavedProfilePolicy(before)):null,usage=zero();
  const changing=!skipChoice&&(explicitPolicyChange(body.message)||targets.some(t=>[...Object.keys(t.filters||{}),...Object.keys(t.exclude_filters||{})].some(f=>mentionedPolicyFields(body.message).includes(f))));
  if(!policy||changing){
   if(current.version!==current.current_version)throw Error('历史画像版本未保存所需筛选条件，或本轮要求修改条件；请先选择当前版本，不会改写历史版本');
   const text=policy?redactProfileMessage(body.message):[...current.sources.map(s=>s.text||''),JSON.stringify(current.profile),redactProfileMessage(body.message)].filter(Boolean).join('\n');
   const model=modelFactory({dataDir,runtimeDir:path.join(directory,'profile-preparations',requestId,'filter-choices')});
   try{policy=await chooseProfilePolicy(model,{text,message:redactProfileMessage(body.message),current:policy,signal,allowedFields:policy?mentionedPolicyFields(body.message):null});}
   catch(error){error.policyUsage=(await model.status()).usage;throw error;}
   usage=(await model.status()).usage;
  }
  for(const t of targets){
   const regionPatch=Object.fromEntries(Object.entries(t.filters||{}).filter(([f])=>['city','province'].includes(f)));
   if(Object.keys(regionPatch).length){
    policy.role_regions??={};const previous=policy.role_regions[t.role]||{};
    // Retain empty arrays as explicit clears, so a prior condition cannot reappear.
    policy.role_regions[t.role]={...previous,...regionPatch};
   }
   const exclusions=Object.fromEntries(Object.entries(t.exclude_filters||{}).filter(([f])=>['city','province'].includes(f)));
   if(Object.keys(exclusions).length){policy.role_region_exclusions??={};policy.role_region_exclusions[t.role]={...policy.role_region_exclusions[t.role],...exclusions};}
  }
  const changed=JSON.stringify(before)!==JSON.stringify(policy);
  if(changed){
   if(current.version!==current.current_version)throw Error('不能修改历史画像版本的筛选条件，请先选择当前版本');
   signal?.throwIfAborted();current=await library.commit({id:current.profile_id,baseVersion:current.version,profile:{...current.profile,matching_policy:policy},message:'保存匹配筛选条件：'+redactProfileMessage(body.message),changes:policyPreview(before,policy,body.message),requestId:requestId+'-filters'});
  }
  const effective=targets.map(t=>({...t,...policyQuery(policy,t.role)}));
  return {current,usage,targets:effective,changed,summary:policySummary(policy)};
 }
 return {catalog,prepare,library,commitDraft,prepareMatchingPolicy};
}
