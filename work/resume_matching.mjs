import {loadFullJobProfiles,fullJobIndexConfig} from './matching_job_index.mjs';
import {deletedJobKeys,scrubDeletedJobs} from './job_deletion.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
import {assessRequirementJobs,coverageVersion,coverageRankedJobs} from './resume_requirement_coverage.mjs';
import {matchVectorJobs,vectorMatchingVersion} from './resume_vector_matching.mjs';
import {matchEvidenceJobs,jobQualificationMetadata} from './matching_evidence_pipeline.mjs';
import {createMatchingEmbeddings,embeddingUsage} from './matching_embeddings.mjs';
import {buildSkillDictionary,skillDictionaryVersion} from './matching-skill-dictionary.mjs';
import {matchKeywordJobs,keywordMatchingVersion,keywordCoverageVersion} from './resume_keyword_matching.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {writeJsonAtomic} from './collector_storage.mjs';
import {createRecruiterModel} from './job-recruiter-model.mjs';
import {managedComputeEnabled,startManagedCompute} from './managed-compute.mjs';
import {assertCollectorResources} from './collector_resources.mjs';
import {redactClassifierText} from './insight-classifier-input.mjs';
import {matchingVersion,matchHash,redactMatchingResume,validateMatchingProfile,validateMatchingReviews,matchingProfilePrompt,matchingReviewPrompt} from './resume_matching_contract.mjs';
import {profileUpdatePrompt,redactProfileMessage,profileEvidenceText,profileMatchingText,validateProfileUpdate} from './resume_matching_memory.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';
import {createProfileVersions} from './profile_versions.mjs';
import {profilePatchPrompt,applyProfileChanges,hasProfileSkill,validateProfilePlan,profileReviewPrompt,validateProfileReview} from './profile_edit_contract.mjs';
const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=async(file,fallback)=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fields=['key','job_id','platform','job_name','company','city','description','salary_raw','salary_midpoint_k','education','education_raw','experience','experience_raw','experience_group','company_size','employment_type','employment_tags','employment_type_raw','employment_evidence','industry','url','source_verified','content_hash'];
export const matchingDirectory=()=>path.resolve(process.env.JOB_RESUME_MATCHING_DIR||'E:/Codex/work/job-resume-matching');
export function matchingComputeProgress(p){
  const stages={bm25_done:'关键词初筛完成',embedding_started:'正在计算新增或变化的岗位向量',embedding_progress:'正在计算新增或变化的岗位向量',embedding_cache_reused:'已复用岗位向量',hybrid_done:'混合召回完成',reranker_started:'正在重排候选岗位',reranker_progress:'正在重排候选岗位',finished:'岗位重排完成'};
  let message=stages[p.stage]||'正在匹配';
  if(p.stage?.startsWith('embedding_')&&Number.isFinite(p.reused_chunks))message+=` · 复用 ${p.reused_chunks} 个文本片段${p.pending_chunks?`，本轮计算 ${p.pending_chunks} 个`:''}`;
  return {stage:p.stage,message,done:p.done??null,total:p.total??null,seconds:p.seconds,
    ...Object.fromEntries(['chunks','unique_chunks','reused_chunks','imported_chunks','encoded_chunks','pending_chunks'].filter(k=>Number.isFinite(p[k])).map(k=>[k,p[k]]))};
}
export function createResumeMatching({dataDir,store,catalog,skillSchema=async()=>null,semanticProfiles=async()=>({}),engine=keywordMatchingVersion,vectorRoles=null,typedMatching=false,matchingPolicies=typedMatching,directory=matchingDirectory(),modelFactory=createRecruiterModel,embeddingsFactory=createMatchingEmbeddings,resources=assertCollectorResources,compute,now=()=>new Date().toISOString()}={}){
  let active=null,starting=false;
  const engineForRole=role=>engine===vectorMatchingVersion&&vectorRoles&&!vectorRoles.includes(role)?keywordMatchingVersion:engine;
  const folder=id=>{if(!uuid.test(String(id)))throw Error('匹配记录ID无效');return path.join(directory,'runs',id);};
  const stateFile=id=>path.join(folder(id),'state.json');
  const save=async run=>{run.updatedAt=now();await writeJsonAtomic(stateFile(run.id),run);};
  const modelFor=run=>modelFactory({dataDir,runtimeDir:path.join(folder(run.id),'deepseek')});
  async function totalUsage(run,model){const chat=(await model.status()).usage;if(run.version!==vectorMatchingVersion)return chat;const vector=await embeddingUsage(path.join(folder(run.id),'embedding-usage'));return {...chat,...Object.fromEntries(['input','output','estimate','unknown','requests'].map(k=>[k,(chat[k]||0)+(vector[k]||0)])),inFlight:chat.inFlight||vector.inFlight,components:{chat,embedding:vector}};}
  async function savedProfile(id){
    const profile=await read(path.join(folder(id),'profile.json'),null);if(profile)return profile;
    const imported=(await read(path.join(folder(id),'result.json'),null))?.profile;if(!imported)return null;
    try{return {...validateMatchingProfile(structuredClone(imported),profileEvidenceText(imported)),source:'saved-profile-evidence'};}catch{return null;}
  }
  async function record(id){const run=await read(stateFile(id),null);if(!run)throw Error('匹配记录不存在');return run;}
  const versions=createProfileVersions({directory,readRun:record,readProfile:savedProfile,now});
  function brief(r){return {...Object.fromEntries(['id','role','status','phase','progress','message','createdAt','updatedAt','sourceRows','candidateRows','estimate','usage','operationUsage','warning','resultAvailable','imported','parentId','profileReply'].map(k=>[k,r[k]])),sessionId:r.sessionId||r.id,revision:r.revision||1};}
  async function status(){
    const ids=await read(path.join(directory,'index.json'),[]),runs=[];
    for(const id of ids){
      const r=await read(stateFile(id),null);if(!r)continue;
      if(!starting&&['preparing','profiling','queued','matching','reviewing'].includes(r.status)&&active?.run.id!==r.id){r.status='interrupted';r.message='服务已中断，结果与计算断点保留；可从断点继续';await save(r);}
      if(!runs.some(existing=>existing.sessionId===(r.sessionId||r.id)))runs.push(brief(r));
      if(runs.length>=30)break;
    }
    const meta=await modelFactory({dataDir,runtimeDir:path.join(directory,'model-status')}).status();
    return {version:engine,busy:!!active||starting,active:active?brief(active.run):null,runs,model:{configured:meta.configured,model:meta.model},score:{type:engine===keywordMatchingVersion?keywordCoverageVersion:coverageVersion,higherIsBetter:true,probability:false}};
  }
  async function result(id){const r=await record(id);const value=scrubDeletedJobs(await read(path.join(folder(id),'result.json'),null),deletedJobKeys(knowledgeDatabasePath(dataDir)));if(!value)throw Error('尚无匹配结果');const current=await versions.current(id).catch(()=>null),original=value.profile||await savedProfile(id);return {...value,run:brief(r),profile_stale:!!(current&&original&&matchHash(profileMatchingText(current.profile))!==matchHash(profileMatchingText(original))),profileVersion:current?.version};}
  async function conversation(id){
    const current=await record(id),chain=[],seen=new Set();let run=current;
    while(run){
      if(seen.has(run.id)||chain.length>=100)throw Error('匹配会话历史异常');seen.add(run.id);
      chain.unshift(run);run=run.parentId?await record(run.parentId):null;
    }
    const messages=[];
    for(const r of chain){
      const input=await read(path.join(folder(r.id),'input.json'),null);
      messages.push({id:r.id+'-user',role:'user',text:input?.message||'上传简历，建立目标岗位画像',attachments:input?.documents?.map(d=>d.name)||[],createdAt:r.createdAt,revision:r.revision||1});
      const p=await savedProfile(r.id);
      if(p)messages.push({id:r.id+'-assistant',role:'assistant',text:r.profileReply||p.reply||'已建立人才画像，可以继续补充技能、项目和业务经历。',createdAt:r.updatedAt,revision:r.revision||1,usage:r.usage|| (await read(path.join(folder(r.id),'result.json'),null))?.usage});
    }
    const profile=await savedProfile(current.id);
    const previous=profile|| (current.parentId?await savedProfile(current.parentId):null);
    const effective=await versions.current(id).catch(()=>null);
    return {run:brief(current),profile:effective?.profile||previous,profileVersion:effective?.version,profileRevision:effective?.revision||(profile?(current.revision||1):Math.max(1,(current.revision||2)-1)),messages};
  }
  async function update(task,values){Object.assign(task.run,values);await save(task.run);}
  function assertTask(task){task.abort.signal.throwIfAborted();}
  async function localCompute(task){
    if(compute)return compute({folder:folder(task.run.id),signal:task.abort.signal,onProgress:progress=>update(task,{progress})});
    await resources();assertTask(task);
    const child=managedComputeEnabled()?startManagedCompute('resume_matching',{folder:folder(task.run.id)}):spawn(process.env.JOB_MATCHING_PYTHON||path.join(project,'work/role_screening_env',process.platform==='win32'?'Scripts/python.exe':'bin/python'),['-B','-u',path.join(project,'work/match_resume_jobs.py'),folder(task.run.id)],{cwd:project,windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1',TEMP:path.join(folder(task.run.id),'temp'),TMP:path.join(folder(task.run.id),'temp')},stdio:['ignore','pipe','pipe']});
    task.child=child;let buffer='',tail='',saves=Promise.resolve(),logWrites=Promise.resolve();
    const log=await fs.open(path.join(folder(task.run.id),'compute.log'),'a');
    const writeLog=chunk=>{logWrites=logWrites.then(()=>log.write(chunk)).catch(error=>{task.progressError=error;child.kill('SIGTERM');});};
    const abort=()=>child.kill('SIGTERM');task.abort.signal.addEventListener('abort',abort,{once:true});
    child.stdout.on('data',chunk=>{
      writeLog(chunk);buffer+=chunk.toString();let i;
      while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);let p;try{p=JSON.parse(line);}catch{continue;}
        const progress=matchingComputeProgress(p);
        saves=saves.then(()=>update(task,{progress})).catch(error=>{task.progressError=error;child.kill('SIGTERM');});
      }
    });
    child.stderr.on('data',chunk=>{tail=(tail+chunk.toString()).slice(-3000);writeLog(chunk);});
    try{await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error(task.abort.signal.aborted?'已停止匹配':'本地匹配计算未完成，请查看执行日志；已保留向量断点')));});await saves;}
    finally{task.abort.signal.removeEventListener('abort',abort);task.child=null;await logWrites;await log.close();}
  }
  async function execute(task){
    const run=task.run,dir=folder(run.id),model=modelFor(run);task.model=model;
    let reviews=[],reviewWarning='';
    try{
      let resume=await fs.readFile(path.join(dir,'resume-redacted.txt'),'utf8');
      let source=await read(path.join(dir,'source.json'),null),jobs=await read(path.join(dir,'jobs.json'),null);
      if(!source||!jobs){
        await update(task,{status:'preparing',phase:'snapshot',message:'正在读取分类器岗位快照'});
        const index=await store.load({signal:task.abort.signal}),snapshot=index.roleSnapshots?.[run.role];assertTask(task);
        if(!snapshot?.jobs?.length)throw Error('当前岗位尚无可用分类器快照，请先生成该岗位的全量分析');
        const keys=new Set(snapshot.jobs.map(j=>j.key));jobs=index.jobs.filter(j=>keys.has(j.key)).map(j=>Object.fromEntries(fields.map(k=>[k,j[k]])));
        if(jobs.length!==keys.size)throw Error('分类器快照与岗位记录不一致，停止匹配');
        source={role:run.role,rows:jobs.length,snapshot:{...snapshot,jobs:undefined},revision:index.report.revision};
        await writeJsonAtomic(path.join(dir,'jobs.json'),jobs);await writeJsonAtomic(path.join(dir,'source.json'),source);
      }
      jobs=scrubDeletedJobs(jobs,deletedJobKeys(knowledgeDatabasePath(dataDir)));
      await update(task,{sourceRows:jobs.length});
      let dictionary=null,sharedProfiles={};
      if(run.version===keywordMatchingVersion){
        sharedProfiles=await read(path.join(dir,'jd-profiles.json'),null);
        if(!sharedProfiles){sharedProfiles=await semanticProfiles(run.role,jobs);await writeJsonAtomic(path.join(dir,'jd-profiles.json'),sharedProfiles);}
        dictionary=await read(path.join(dir,'skill-dictionary.json'),null);
        if(dictionary?.version!==skillDictionaryVersion)dictionary=null;
        if(!dictionary){dictionary=buildSkillDictionary(run.role,await skillSchema(run.role,source.snapshot),sharedProfiles);await writeJsonAtomic(path.join(dir,'skill-dictionary.json'),dictionary);}
      }
      const usageBefore=await totalUsage(run,model);if(usageBefore.unknown||usageBefore.inFlight)throw Error('存在用量未知的模型请求，已保留结果，不自动追加费用');
      const budget={limit:run.budget,spent:usageBefore.estimate};
      let profile=await read(path.join(dir,'profile.json'),null);
      if(!profile){
        await update(task,{status:'profiling',phase:'profile',message:'DeepSeek正在解析简历能力'});
        if(run.parentId){
          const input=await read(path.join(dir,'input.json'),null),memory=await conversation(run.parentId);
          const effective=await versions.current(run.parentId),previous=effective.profile;
          if(run.baseProfileVersion&&effective.version!==run.baseProfileVersion)throw Error('画像已有新版本，未覆盖当前画像');
          if(!previous||!input)throw Error('上一版画像或补充资料缺失，未发起模型请求');
          const pool=[profileEvidenceText(previous),profileMatchingText(previous),input.message,...input.documents.map(d=>d.text)].join('\n\n');
          const parsed=await model.request(profileUpdatePrompt,{target_role:run.role,current_profile:previous,conversation:memory.messages,message:input.message,documents:input.documents,evidence_pool:pool},{signal:task.abort.signal,budget,maxTokens:5600});assertTask(task);
          profile={...validateProfileUpdate(parsed,pool),model:parsed._model};
          const committed=await versions.commit(run.parentId,{baseVersion:effective.version,profile,changes:[],message:input.message,usage:parsed._usage,attemptId:run.id});
          run.profileVersion=committed.version;
          run.profileReply=profile.reply;
          resume=profileMatchingText(profile);
          await fs.writeFile(path.join(dir,'resume-redacted.txt'),resume,{mode:0o600});
        }else{
          const parsed=await model.request(matchingProfilePrompt,{resume,target_role:run.role},{signal:task.abort.signal,budget,maxTokens:run.version===keywordMatchingVersion?7000:3600});assertTask(task);
          profile={...validateMatchingProfile(parsed,resume),model:parsed._model};
        }
        await writeJsonAtomic(path.join(dir,'profile.json'),profile);await save(run);
      }
      let ranked,performance,coverage;
      if(run.version===keywordMatchingVersion){
        await update(task,{status:'matching',phase:'matching',message:'正在匹配岗位技能关键词'});
        const computed=await matchKeywordJobs({jobs,profile,dictionary,semanticProfiles:sharedProfiles,cacheFile:path.join(directory,'skill-indexes',matchHash(run.role)+'.json'),signal:task.abort.signal,onProgress:progress=>update(task,{progress:{...progress,message:'正在匹配岗位技能关键词'}})});
        ({ranked,performance,coverage}=computed);
        for(const [name,value] of Object.entries({'ranked.json':ranked,'performance.json':performance,'coverage.json':coverage}))await writeJsonAtomic(path.join(dir,name),value);
      }else if(run.version===vectorMatchingVersion){
        await update(task,{status:'matching',phase:'matching',message:'正在按技能召回岗位，再核验资历'});
        const fullConfig=typedMatching?await fullJobIndexConfig(dataDir):null;
        const embeddings=embeddingsFactory({dataDir,directory:path.join(fullConfig?.directory||directory,'vector-cache'),usageDirectory:path.join(dir,'embedding-usage')});
        const fullIndex=typedMatching?await loadFullJobProfiles({dataDir,role:run.role,jobs,embeddingIdentity:embeddings.identity}):null;
        sharedProfiles=fullIndex?.profiles||await semanticProfiles(run.role,jobs);
        const evidenceResume=run.parentId?profileMatchingText(profile):resume;
        const indexedJobs=typedMatching?jobs.filter(j=>sharedProfiles[j.key]):jobs;
        if(typedMatching&&!indexedJobs.length)throw Error('该方向尚无已标注岗位，请先完成分类器联合标注或增量提取');
        const computed=typedMatching?await matchEvidenceJobs({jobs,candidateProfiles:sharedProfiles,resume:evidenceResume,model,embeddings,dataDir,directory:path.join(directory,'evidence-cache'),budget,signal:task.abort.signal,onProgress:progress=>update(task,{progress})}):await matchVectorJobs({jobs,profile,semanticProfiles:sharedProfiles,embeddings,signal:task.abort.signal,onProgress:progress=>update(task,{progress})});
        if(typedMatching){computed.performance.source_rows=jobs.length;computed.performance.unindexed_rows=jobs.length-computed.performance.indexed_rows;if(fullIndex)Object.assign(computed.performance,{recall_scope:fullIndex.version.startsWith('textcnn')?'all-published-textcnn-index':'all-published-uie-index',index_coverage:fullIndex.counts,index_version:fullIndex.version,recall_extraction_source:fullIndex.version.startsWith('textcnn')?'textcnn-batch':'uie-batch',index_model:fullIndex.uie_identity});}
        if(computed.typedProfile)await writeJsonAtomic(path.join(dir,'typed-profile.json'),computed.typedProfile);
        ({ranked,performance}=computed);
        await update(task,{candidateRows:ranked.length,status:'reviewing',phase:'review',message:'正在核对岗位技能与资历条件'});
        coverage=await read(path.join(dir,'coverage.json'),{});
        try{await assessRequirementJobs({jobs:ranked.slice(0,12).map(j=>({key:j.key,title:j.job_name,jd:redactClassifierText(j.description),metadata:jobQualificationMetadata(j),requirementExtraction:j.requirementExtraction})),resume:evidenceResume,model,budget,cache:coverage,signal:task.abort.signal,onSave:value=>writeJsonAtomic(path.join(dir,'coverage.json'),value),onProgress:progress=>update(task,{progress})});}
        catch(error){assertTask(task);reviewWarning=error.message;}
        ranked=coverageRankedJobs(ranked,coverage).map((j,i)=>({...j,retrieval_rank:j.rank,rank:i+1}));
        if(performance.unindexed_rows)reviewWarning=[reviewWarning,performance.matching_policy==='skills-eligibility-v1'?`${performance.unindexed_rows}条岗位缺少可用技能原文（可能未提取或筛分后无明确技能），未参与技能召回；请核对原始JD与技能提取`:`${performance.unindexed_rows}条岗位尚无可用原文标签，未参与向量召回；可在训练或增量标注中补齐`].filter(Boolean).join('；');
        for(const [name,value] of Object.entries({'ranked.json':ranked,'performance.json':performance}))await writeJsonAtomic(path.join(dir,name),value);
      }else{
      ranked=await read(path.join(dir,'ranked.json'),null);performance=await read(path.join(dir,'performance.json'),null);
      if(!ranked||!performance){await update(task,{status:'matching',phase:'matching',message:'正在检索与重排岗位'});await localCompute(task);assertTask(task);ranked=await read(path.join(dir,'ranked.json'),null);performance=await read(path.join(dir,'performance.json'),null);}
      if(!Array.isArray(ranked)||!ranked.length||!performance||ranked.some((j,i)=>!Number.isFinite(j.rerank_score)||j.rank!==i+1))throw Error('本地匹配结果无效');
      await update(task,{candidateRows:ranked.length,status:'reviewing',phase:'review',message:'正在核对前列岗位的匹配依据'});
      coverage=await read(path.join(dir,'coverage.json'),{});
      try{await assessRequirementJobs({jobs:ranked.slice(0,12).map(j=>({key:j.key,title:j.job_name,jd:redactClassifierText(j.description)})),resume,model,budget,cache:coverage,signal:task.abort.signal,onSave:value=>writeJsonAtomic(path.join(dir,'coverage.json'),value),onProgress:progress=>update(task,{progress})});}
      catch(error){assertTask(task);reviewWarning=error.message;}
      }
      assertTask(task);const usage=await totalUsage(run,model);
      const output={version:run.version,role:run.role,sourceRows:jobs.length,createdAt:now(),profile,jobs:ranked,reviews:Object.fromEntries(reviews.map(r=>[r.key,r])),reviewCount:reviews.length,coverage,source,performance,usage,dictionary,score:{type:dictionary?keywordCoverageVersion:coverageVersion,probability:false,higherIsBetter:true}};
      await writeJsonAtomic(path.join(dir,'result.json'),output);
      await update(task,{status:'completed',phase:'completed',message:'匹配完成',resultAvailable:true,estimate:usage.estimate,usage,operationUsage:usage,warning:reviewWarning||null,progress:null});
    }catch(error){
      const usage=await totalUsage(run,model).catch(()=>null);
      await update(task,{status:task.abort.signal.aborted?'cancelled':'failed',message:task.abort.signal.aborted?'已停止，计算断点与已发生用量保留':String(error.message).replace(/sk-[\w.-]+/g,'[密钥隐藏]'),estimate:usage?.estimate??run.estimate,usage:usage||run.usage,progress:null});
    }finally{if(active===task)active=null;}
  }
  async function executeCoverage(task){
    const run=task.run,dir=folder(run.id),model=modelFor(run);task.model=model;
    try{
      const value=await read(path.join(dir,'result.json'),null),resume=run.parentId?profileMatchingText(value.profile):await fs.readFile(path.join(dir,'resume-redacted.txt'),'utf8');
      const coverage=await read(path.join(dir,'coverage.json'),value.coverage||{}),usage=await totalUsage(run,model);
      if(usage.unknown||usage.inFlight)throw Error('存在用量未知的请求，不自动继续付费');
      const budget={limit:run.budget,spent:(run.billingOffset||0)+usage.estimate};
      await assessRequirementJobs({jobs:value.jobs.filter(j=>run.coverageKeys.includes(j.key)).map(j=>({key:j.key,title:j.job_name,jd:redactClassifierText(j.description),metadata:jobQualificationMetadata(j),requirementExtraction:j.requirementExtraction})),resume,model,budget,cache:coverage,signal:task.abort.signal,
        onSave:async cache=>{await writeJsonAtomic(path.join(dir,'coverage.json'),cache);const usage=await totalUsage(run,model);await writeJsonAtomic(path.join(dir,'result.json'),{...value,coverage:cache,coverageUpdatedAt:now(),score:{type:coverageVersion,probability:false},usage:{...usage,estimate:(run.billingOffset||0)+usage.estimate}});},
        onProgress:progress=>update(task,{progress})});
      const current=await totalUsage(run,model);run.operationUsage={input:Math.max(0,(current.input||0)-(run.operationUsageBefore?.input||0)),output:Math.max(0,(current.output||0)-(run.operationUsageBefore?.output||0)),estimate:Math.max(0,current.estimate-(run.operationUsageBefore?.estimate||0)),unknown:Math.max(0,(current.unknown||0)-(run.operationUsageBefore?.unknown||0))};await update(task,{status:'completed',message:'岗位要求核验完成',resultAvailable:true,estimate:(run.billingOffset||0)+current.estimate,usage:{...current,estimate:(run.billingOffset||0)+current.estimate},warning:null,progress:null});
    }catch(error){
      const usage=await totalUsage(run,model).catch(()=>null);await update(task,{status:task.abort.signal.aborted?'cancelled':'failed',message:String(error.message).replace(/sk-[\w.-]+/g,'[密钥隐藏]'),estimate:(run.billingOffset||0)+(usage?.estimate||0),usage:usage||run.usage,progress:null});
    }finally{if(active===task)active=null;}
  }
  function launch(run){const task={run,abort:new AbortController(),child:null,model:null};active=task;task.promise=run.phase==='coverage'?executeCoverage(task):execute(task);}
  async function assess(body){
    if(body?.shareConfirmed!==true||!uuid.test(body.requestId||'')||!Array.isArray(body.keys)||!body.keys.length||body.keys.length>10||new Set(body.keys).size!==body.keys.length)throw Error('请明确确认本页最多10条岗位的逐项核验');
    const run=await record(body.id),dir=folder(run.id),fingerprint=matchHash(JSON.stringify(['coverage',body.id,body.keys.toSorted()])),receipt=path.join(directory,'requests',body.requestId+'.json'),prior=await read(receipt,null);
    if(prior){if(prior.fingerprint!==fingerprint)throw Error('同一请求标识不能用于不同参数');return brief(await record(prior.id));}
    if(active||starting)throw Error('已有匹配任务运行中');starting=true;
    try{
      const value=await read(path.join(dir,'result.json'),null);if(!value||body.keys.some(k=>!value.jobs.some(j=>j.key===k)))throw Error('请选择本轮候选岗位');
      if(value.version===keywordMatchingVersion)return brief(run);
      await fs.access(path.join(dir,'resume-redacted.txt')).catch(()=>{throw Error('此历史记录未保存脱敏简历，请上传简历新建匹配');});
      const assessModel=modelFor(run),meta=await assessModel.status();meta.usage=await totalUsage(run,assessModel);if(!meta.configured)throw Error('请先配置DeepSeek');if(meta.usage.unknown||meta.usage.inFlight)throw Error('存在用量未知的请求，不自动追加付费');
      run.billingOffset=Math.max(run.billingOffset||0,(run.estimate||0)-meta.usage.estimate,(value.usage?.estimate||0)-meta.usage.estimate);
      run.operationUsageBefore=structuredClone(meta.usage);
      Object.assign(run,{status:'reviewing',phase:'coverage',coverageKeys:body.keys,message:'正在逐项核验岗位要求',warning:null});await save(run);await fs.mkdir(path.dirname(receipt),{recursive:true});await writeJsonAtomic(receipt,{id:run.id,fingerprint});launch(run);return brief(run);
    }finally{starting=false;}
  }
  async function start(body){
    if(!body||body.shareConfirmed!==true)throw Error('请同意DeepSeek解析脱敏简历');
    if(!uuid.test(body.requestId||''))throw Error('匹配请求标识无效');
    const resume=redactMatchingResume(body.resume,body.filename),fingerprint=matchHash(JSON.stringify([body.role,resume]));
    const prior=await read(path.join(directory,'requests',body.requestId+'.json'),null);
    if(prior){if(prior.fingerprint!==fingerprint)throw Error('同一请求标识不能用于不同的简历或参数');return brief(await record(prior.id));}
    if(active||starting)throw Error('已有简历匹配正在运行，请等待或停止');starting=true;
    try{
      const roles=(await catalog()).roles;if(!roles.some(r=>r.role===body.role&&r.status==='ready'))throw Error('请选择已训练成功且可用的岗位分类器');
      if(!(await modelFactory({dataDir,runtimeDir:path.join(directory,'model-status')}).status()).configured)throw Error('请先在求职助手中配置DeepSeek');
      if(![keywordMatchingVersion,vectorMatchingVersion].includes(engine)&&!compute)for(const f of ['bge-small-zh-v1.5','mmarco-mMiniLMv2-L12-H384-v1'])await fs.access(path.join(project,'work/role_screening_models',f,'model.safetensors')).catch(()=>{throw Error('本地匹配模型不可用，请检查运行环境');});
      const id=randomUUID(),dir=folder(id);await fs.mkdir(path.join(dir,'temp'),{recursive:true});
      const run={id,sessionId:id,revision:1,role:body.role,status:'preparing',phase:'snapshot',createdAt:now(),budget:null,estimate:0,requestId:body.requestId,resumeHash:matchHash(resume),version:engineForRole(body.role),message:'已创建匹配任务'};
      await fs.writeFile(path.join(dir,'resume-redacted.txt'),resume,{mode:0o600});await writeJsonAtomic(path.join(dir,'config.json'),{role:run.role,cacheDir:path.join(directory,'indexes')});await save(run);
      await writeJsonAtomic(path.join(dir,'input.json'),{message:'已上传简历，请建立人才画像并匹配'+run.role,documents:body.filename?[{name:path.basename(body.filename),text:''}]:[]});
      await fs.mkdir(path.join(directory,'requests'),{recursive:true});
      await writeJsonAtomic(path.join(directory,'requests',body.requestId+'.json'),{id,fingerprint});
      const ids=await read(path.join(directory,'index.json'),[]);await writeJsonAtomic(path.join(directory,'index.json'),[id,...ids]);launch(run);return brief(run);
    }finally{starting=false;}
  }
  async function message(body){
    if(body?.shareConfirmed!==true||!uuid.test(body.requestId||''))throw Error('请确认DeepSeek处理补充资料');
    const parent=await record(body.id);
    const text=body.message?.trim()?redactProfileMessage(body.message):'';
    if(!Array.isArray(body.documents)||body.documents.length>3)throw Error('每轮最多补充3份资料');
    const documents=body.documents.map(d=>({name:path.basename(String(d.name||'补充资料')).slice(0,240),text:redactMatchingResume(d.text,d.name)}));
    if(!text&&!documents.length)throw Error('请填写修改要求或上传补充资料');
    if(documents.reduce((n,d)=>n+d.text.length,0)>60000)throw Error('本轮补充资料合计不能超过60000字');
    const fingerprint=matchHash(JSON.stringify(['message',body.id,text,documents]));
    const receipt=path.join(directory,'requests',body.requestId+'.json'),prior=await read(receipt,null);
    if(prior){if(prior.fingerprint!==fingerprint)throw Error('同一请求标识不能用于不同参数');return brief(await record(prior.id));}
    if(active||starting)throw Error('已有匹配任务运行中，请等待本轮完成');starting=true;
    try{
      const ids=await read(path.join(directory,'index.json'),[]);
      for(const id of ids){const r=await record(id);if((r.sessionId||r.id)===(parent.sessionId||parent.id)){
        if(id!==parent.id)throw Error('当前会话已有更新版本，请刷新后继续');break;
      }}
      if(!['completed','failed','cancelled','interrupted'].includes(parent.status))throw Error('当前画像仍在处理中');
      if(!await savedProfile(parent.id))throw Error('尚未建立可用画像，请先完成首次匹配');
      if((parent.revision||1)>=100)throw Error('当前会话已达到100轮，请新建目标岗位会话');
      const meta=await modelFor(parent).status();if(meta.usage.unknown||meta.usage.inFlight)throw Error('上一轮存在用量未知的请求，请先核对账单');
      if(!meta.configured)throw Error('请先配置DeepSeek');
      const effectiveProfile=await versions.current(parent.id),previousProfile=effectiveProfile.profile;
      const id=randomUUID(),dir=folder(id),run={id,sessionId:parent.sessionId||parent.id,parentId:parent.id,baseProfileVersion:effectiveProfile.version,revision:(parent.revision||1)+1,role:parent.role,status:'preparing',phase:'snapshot',createdAt:now(),budget:null,estimate:0,requestId:body.requestId,version:engineForRole(parent.role),message:'正在更新人才画像并重新匹配'};
      await fs.mkdir(path.join(dir,'temp'),{recursive:true});
      await fs.writeFile(path.join(dir,'resume-redacted.txt'),await fs.readFile(path.join(folder(parent.id),'resume-redacted.txt'),'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return profileEvidenceText(previousProfile);}),{mode:0o600});
      const previousCoverage=await read(path.join(folder(parent.id),'coverage.json'),{});
      const requirementsOnly=Object.fromEntries(Object.entries(previousCoverage).filter(([,c])=>c.version===coverageVersion&&Array.isArray(c.requirements)).map(([key,c])=>[key,{version:c.version,jdHash:c.jdHash,requirements:c.requirements,qualificationRequirements:c.qualificationRequirements,qualities:c.qualities,complete:false}]));
      await writeJsonAtomic(path.join(dir,'coverage.json'),requirementsOnly);
      await writeJsonAtomic(path.join(dir,'input.json'),{message:text||'请从补充资料中提取并完善人才画像',documents});
      await writeJsonAtomic(path.join(dir,'config.json'),{role:run.role,cacheDir:path.join(directory,'indexes')});await save(run);
      await fs.mkdir(path.dirname(receipt),{recursive:true});await writeJsonAtomic(receipt,{id,fingerprint});
      await writeJsonAtomic(path.join(directory,'index.json'),[id,...ids]);launch(run);return brief(run);
    }finally{starting=false;}
  }
  async function resume(body){
    if(active||starting)throw Error('已有简历匹配正在运行');if(body.shareConfirmed!==true)throw Error('请确认继续原轮次');
    starting=true;try{const run=await record(body.id);if(!['failed','interrupted','cancelled'].includes(run.status)||(run.imported&&run.phase!=='coverage'))throw Error('当前记录不能继续');const usage=(await modelFor(run).status()).usage;if(usage.unknown||usage.inFlight)throw Error('上轮用量未知，不自动追加付费请求');run.status=run.phase==='coverage'?'reviewing':'preparing';run.message='从断点继续匹配';await save(run);launch(run);return brief(run);}finally{starting=false;}
  }
  async function cancel(){if(active){active.abort.abort();active.model?.cancel();active.child?.kill('SIGTERM');}return {message:'已请求停止，已完成结果与用量保留'};}
  async function editProfile(body){
    if(body.shareConfirmed!==true||!uuid.test(body.requestId||''))throw Error('请明确提出画像修改要求');
    if(active||starting)throw Error('匹配正在运行，请完成后再修改画像');
    const current=await versions.current(body.id),message=redactProfileMessage(body.message);
    body={...body,...validateProfilePlan({type:'profile',steps:[{operation:'update_profile',requests:body.requests,...(body.if_missing_skill?{if_missing_skill:body.if_missing_skill}:{})}]},message).steps[0]};
    const normalization=body.requests.filter(r=>r.skill_name&&r.skill_name!==r.target).map(r=>`将“${r.target}”按 ${r.skill_name} 理解。`).join('');
    const attemptDir=path.join(directory,'profile-edits',body.requestId),prior=await read(path.join(attemptDir,'result.json'),null);
    const fingerprint=matchHash(JSON.stringify([body.id,message,body.requests,body.if_missing_skill]));
    if(prior){if(prior.fingerprint!==fingerprint)throw Error('同一请求不能用于不同修改');return prior;}
    if(body.if_missing_skill&&hasProfileSkill(current.profile,body.if_missing_skill))return {status:'unchanged',message:normalization+`画像中已记录 ${body.if_missing_skill}，没有重复添加。`,version:current.version,changes:[],usage:{input:0,output:0,estimate:0,unknown:0,requests:0}};
    await fs.mkdir(attemptDir,{recursive:true});
    await writeJsonAtomic(path.join(attemptDir,'input.json'),{baseVersion:current.version,requests:body.requests,message,if_missing_skill:body.if_missing_skill});
    const model=modelFactory({dataDir,runtimeDir:path.join(attemptDir,'deepseek')});
    let committed=null;
    try{
      let draft,applied,review;
      for(let pass=0;pass<2;pass++){
        draft=await model.request(profilePatchPrompt,{current_profile:current.profile,requests:body.requests,message,evidence_pool:profileEvidenceText(current.profile)+'\n'+message,...(review?{rejected_draft:draft,validation_feedback:review}: {})},{maxTokens:6000});
        await writeJsonAtomic(path.join(attemptDir,`draft-${pass}.json`),draft);
        applied=applyProfileChanges(current.profile,draft,{message,requests:body.requests});
        const facts=p=>({skills:p.skills,projects:p.projects,business_experience:p.business_experience});
        review=await model.request(profileReviewPrompt,{message,requests:body.requests,current_profile:facts(current.profile),candidate_profile:facts(applied.profile),changes:applied.changes},{maxTokens:1800});
        await writeJsonAtomic(path.join(attemptDir,`review-${pass}.json`),review);
        if(validateProfileReview(review,body.requests.length))break;
        if(pass===1)throw Error('修改草稿未通过事实核对：'+review.issues.join('；').slice(0,180));
      }
      const usage=(await model.status()).usage;
      if(body.if_missing_skill&&(!hasProfileSkill(applied.profile,body.if_missing_skill)||applied.changes.some(c=>c.field!=='skills'||c.op!=='add'||!hasProfileSkill({skills:[c.after]},body.if_missing_skill))))throw Error('条件补充未准确新增所需技能');
      if(body.if_missing_skill&&normalization)for(const c of applied.changes){c.after.source_name=body.requests[0].target;const item=applied.profile.skills.find(s=>s.name===c.after.name);item.source_name=c.after.source_name;}
      const saved=await versions.commit(body.id,{baseVersion:current.version,...applied,message,usage,attemptId:body.requestId});
      committed={saved,applied,usage};
      const result={status:'completed',message:normalization+`画像已保存为 v${saved.revision}。\n`+draft.changes.map(c=>`${c.op==='add'?'新增':c.op==='remove'?'移除':'修改'}：${c.after?.name||c.before?.name}${c.after?.qualification?'（'+c.after.qualification+'）':''}${c.field==='projects'&&c.after?'；职责：'+c.after.responsibility:''}`).join('\n'),version:saved.version,revision:saved.revision,changes:applied.changes,usage,fingerprint};
      await writeJsonAtomic(path.join(attemptDir,'result.json'),result);return result;
    }catch(error){if(committed)return {status:'completed',message:`画像已保存为 v${committed.saved.revision}，操作回执写入失败，请查看当前画像。`,version:committed.saved.version,changes:committed.applied.changes,usage:committed.usage,fingerprint};const result={status:'failed',message:`画像修改未保存：${String(error.message).replace(/sk-[\w.-]+/g,'[密钥隐藏]').slice(0,250)}。当前有效画像保留，可重试。`,version:current.version,changes:[],usage:(await model.status().catch(()=>({}))).usage,fingerprint};await writeJsonAtomic(path.join(attemptDir,'result.json'),result);return result;}
  }
  async function rematchProfile(body){
    if(body.shareConfirmed!==true||!uuid.test(body.requestId||''))throw Error('请确认按当前画像重新匹配');
    if(active||starting)throw Error('已有匹配正在运行');starting=true;
    try{
      const effective=await versions.current(body.id),parent=await record(effective.baseRunId),text=profileMatchingText(effective.profile);
      if(!text)throw Error('当前画像没有可匹配事实，请先补充经历');
      const fingerprint=matchHash('rematch:'+body.id),receipt=path.join(directory,'requests',body.requestId+'.json'),prior=await read(receipt,null);if(prior){if(prior.fingerprint!==fingerprint)throw Error('同一请求不能用于不同匹配');return brief(await record(prior.id));}
      const id=randomUUID(),dir=folder(id),run={id,sessionId:effective.sessionId,parentId:parent.id,profileVersion:effective.version,revision:effective.revision,role:parent.role,status:'preparing',phase:'snapshot',createdAt:now(),budget:null,estimate:0,requestId:body.requestId,version:engineForRole(parent.role),message:'按当前已保存画像重新匹配'};
      await fs.mkdir(path.join(dir,'temp'),{recursive:true});await fs.writeFile(path.join(dir,'resume-redacted.txt'),text);await writeJsonAtomic(path.join(dir,'profile.json'),effective.profile);
      await writeJsonAtomic(path.join(dir,'input.json'),{message:'按当前画像重新匹配',documents:[]});await writeJsonAtomic(path.join(dir,'config.json'),{role:parent.role,cacheDir:path.join(directory,'indexes')});await save(run);
      const ids=await read(path.join(directory,'index.json'),[]);await writeJsonAtomic(path.join(directory,'index.json'),[id,...ids]);await fs.mkdir(path.dirname(receipt),{recursive:true});await writeJsonAtomic(receipt,{id,profileVersion:effective.version,fingerprint});launch(run);return brief(run);
    }finally{starting=false;}
  }
  const profiles=createProfilePreparation({directory,dataDir,modelFactory,now,matchingPolicies,legacy:{
    current:versions.current,session:async id=>{const r=await record(id);return r.sessionId||r.id;},
    list:async()=>{const ids=await read(path.join(directory,'index.json'),[]),seen=new Set(),rows=[];for(const id of ids){const r=await record(id).catch(()=>null);if(!r)continue;const sessionId=r.sessionId||r.id;if(seen.has(sessionId))continue;seen.add(sessionId);rows.push({id,sessionId,role:r.role});}return rows;}
  }});
  return {status,start,resume,assess,result,conversation,message,cancel,editProfile,rematchProfile,currentProfile:versions.current,
    async coverageCheckpoint({profileId,profileVersion,role,model}){
      const dir=path.join(directory,'coverage-checkpoints',matchHash(JSON.stringify([profileId,profileVersion,role,model,new Date().toISOString().slice(0,10)])));
      const cache={};
      for(const file of await fs.readdir(dir).catch(e=>{if(e.code==='ENOENT')return [];throw e;}))if(file.endsWith('.json')){const saved=await read(path.join(dir,file),null);if(saved?.key&&saved.value)cache[saved.key]=saved.value;}
      return {cache,save:async values=>{await fs.mkdir(dir,{recursive:true});for(const [key,value] of Object.entries(values))await writeJsonAtomic(path.join(dir,matchHash(key)+'.json'),{key,value});}};
    },
    async retrieveCandidates({jobs,profile,resume,role,snapshot,requestId,signal,onProgress}){
      if(!uuid.test(String(requestId)))throw Error('检索请求ID无效');
      if(engineForRole(role)!==vectorMatchingVersion){const profiles=await semanticProfiles(role,jobs),dictionary=buildSkillDictionary(role,await skillSchema(role,snapshot),profiles);return matchKeywordJobs({jobs,profile,dictionary,semanticProfiles:profiles,signal,onProgress});}
      const usageDirectory=path.join(directory,'career-plans',requestId,'embedding-usage');
      const prior=await embeddingUsage(usageDirectory);if(prior.unknown||prior.inFlight)throw Error('向量请求用量未知，请检查本轮执行记录');
      if(typedMatching){const model=modelFactory({dataDir,runtimeDir:path.join(directory,'career-plans',requestId,'extraction')});const status=await model.status();if(status.usage.unknown||status.usage.inFlight)throw Error('画像提取请求用量未知，请检查本轮执行记录');const fullConfig=await fullJobIndexConfig(dataDir);const embeddings=embeddingsFactory({dataDir,directory:path.join(fullConfig?.directory||directory,'vector-cache'),usageDirectory});const fullIndex=await loadFullJobProfiles({dataDir,role,jobs,embeddingIdentity:embeddings.identity});const shared=fullIndex?.profiles||await semanticProfiles(role,jobs),indexed=jobs.filter(j=>shared[j.key]);if(!indexed.length)throw Error('该方向尚无已标注岗位，请先完成分类器联合标注或增量提取');const result=await matchEvidenceJobs({jobs,candidateProfiles:shared,resume:resume??profileMatchingText(profile),dataDir,model,directory:path.join(directory,'evidence-cache'),embeddings,signal,onProgress});result.performance.source_rows=jobs.length;result.performance.unindexed_rows=jobs.length-result.performance.indexed_rows;if(fullIndex)Object.assign(result.performance,{recall_scope:fullIndex.version.startsWith('textcnn')?'all-published-textcnn-index':'all-published-uie-index',index_coverage:fullIndex.counts,index_version:fullIndex.version,recall_extraction_source:fullIndex.version.startsWith('textcnn')?'textcnn-batch':'uie-batch',index_model:fullIndex.uie_identity});return result;}
      return matchVectorJobs({jobs,profile,semanticProfiles:await semanticProfiles(role,jobs),embeddings:embeddingsFactory({dataDir,directory:path.join(directory,'vector-cache'),usageDirectory}),signal,onProgress});
    },
    async retrievalUsage(requestId){if(!uuid.test(String(requestId)))throw Error('检索请求ID无效');const vector=await embeddingUsage(path.join(directory,'career-plans',requestId,'embedding-usage'));if(!typedMatching)return vector;const chat=(await modelFactory({dataDir,runtimeDir:path.join(directory,'career-plans',requestId,'extraction')}).status()).usage;return {...vector,...Object.fromEntries(['input','output','estimate','unknown','requests'].map(k=>[k,(vector[k]||0)+(chat[k]||0)])),inFlight:vector.inFlight||chat.inFlight,components:{embedding:vector,extraction:chat}};},
    usesSavedMatchingPolicy:matchingPolicies,prepareMatchingPolicy:profiles.prepareMatchingPolicy,prepareProfile:profiles.prepare,profileCatalog:profiles.catalog,profileLibrary:profiles.library,commitProfileDraft:profiles.commitDraft,
    async diagnosticSnapshot(id){
      const origin=await record(id),session=origin.sessionId||origin.id,ids=await read(path.join(directory,'index.json'),[id]);let latestRun=null;
      for(const key of [...new Set([...ids,id])]){const r=await record(key).catch(()=>null);if(!r||(r.sessionId||r.id)!==session)continue;latestRun??=brief(r);
        if(await read(path.join(folder(key),'result.json'),null))return {result:await result(key),currentProfile:await versions.current(id).catch(()=>null),latestRun};
      }
      return {result:null,currentProfile:await versions.current(id).catch(()=>null),latestRun};
    },
    async usageRecords(ids){
      return Promise.all([...new Set(ids)].map(async id=>{
        try{const run=await record(id);return Object.fromEntries(['id','parentId','role','status','createdAt','usage','operationUsage'].map(k=>[k,run[k]]));}
        catch{return {id,status:'unavailable'};}
      }));
    },
    get busy(){return starting||!!active;},async close(){await cancel();await active?.promise;}};
}
export function createResumeMatchingHandler(service){
  return async(req,res,pathname)=>{
    if(!pathname.startsWith('/api/resume-matching'))return false;
    const send=(code,value)=>{res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));return true;};
    try{
      const url=new URL(req.url,'http://localhost');
      if(req.method==='GET'&&pathname==='/api/resume-matching')return send(200,url.searchParams.get('summary')==='1'?{busy:service.busy}:await service.status());
      if(req.method==='GET'&&pathname==='/api/resume-matching/result')return send(200,await service.result(url.searchParams.get('id')));
      if(req.method==='GET'&&pathname==='/api/resume-matching/conversation')return send(200,await service.conversation(url.searchParams.get('id')));
      if(req.method!=='POST')return send(405,{error:'请求方法不支持'});
      if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(415,{error:'请使用JSON请求'});
      const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>400000)throw Error('简历请求过大');chunks.push(chunk);}
      const body=JSON.parse(Buffer.concat(chunks).toString());if(!body||typeof body!=='object'||Array.isArray(body))throw Error('请求参数无效');
      if(pathname==='/api/resume-matching/start')return send(202,{run:await service.start(body)});
      if(pathname==='/api/resume-matching/message')return send(202,{run:await service.message(body)});
      if(pathname==='/api/resume-matching/assess')return send(202,{run:await service.assess(body)});
      if(pathname==='/api/resume-matching/resume')return send(202,{run:await service.resume(body)});
      if(pathname==='/api/resume-matching/cancel')return send(202,await service.cancel());
      return send(404,{error:'接口不存在'});
    }catch(error){return send(400,{error:error.message});}
  };
}

