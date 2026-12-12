import {roleNameKey} from './role-name-identity.mjs';
import {matchingRoleTraining,matchingRolePreparation,trainingLinkState} from './role-preparation-links.mjs';
import {scopeQueryIdentity} from './consultation-scope-choice.mjs';
import {sumPreparationUsage,trainingPreparationUsage,preparationUsage} from './preparation-usage.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {writeJsonAtomic} from './collector_storage.mjs';
import {preparationBudget} from './preparation-budget.mjs';
import {traceOperation} from './assistant_observability.mjs';

const terminal=new Set(['completed','cancelled','superseded']);
const errors=new Set(['failed','partial','paused','interrupted','cancelled','needs_samples','needs_validation','awaiting_confirmation','rejected']);
const canPrepareTraining=pool=>pool?.sufficient===true&&pool.requiresSemanticRecall!==true&&pool.annotationReadiness?.ready!==false&&pool.candidates>=143&&pool.usable>=500;
const trainingPoolText=pool=>pool?.requiresSemanticRecall?'目标疑似数据量尚未完成评估，不能开始标注或训练。':`目标疑似候选 ${pool.candidates} 条、可用去重正文 ${pool.usable} 条；疑似候选不是已确认正例。`;
const clean=e=>String(e?.message||e).replace(/(?:sk-|lsv2_)[\w.-]+/g,'[密钥隐藏]').slice(0,350);
const authorization=w=>({taskId:w.taskId,role:w.role,scope:w.scope,queryScope:w.queries,...(w.scopeChoice?{scopeChoice:w.scopeChoice,scopeDecision:w.scopeDecision||null}:{}),collectionConfig:w.collectionPlan?.config||null,maxCost:w.maxCost,steps:w.steps});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const trainingAuthorization=w=>digest({scope:authorization(w),trainingKeywords:w.role});
const collectionPause=w=>w.status==='paused'&&w.stage==='collection'&&!w.uncertain&&(w.pauseReason==='collection'||!w.pauseReason&&/^采集/.test(w.message||''));
const trainingPause=w=>w.status==='paused'&&w.stage==='training'&&w.trainingJobId&&!w.uncertain&&(!w.pauseReason||w.pauseReason==='training');
export function preparationCard(w){
  const pool=w.pool?structuredClone(w.pool):null;
  if(pool){delete pool.sources;if(pool.sourceSummary){delete pool.sourceSummary.taskIds;delete pool.sourceSummary.countError;}}
  return {...(w.link?{link:w.link}:{}),id:w.id,operation:'consultation_preparation',parentTaskId:w.taskId,role:w.role,scopeChoice:w.scopeChoice,scopeDecision:w.scopeDecision,usage:preparationUsage(w),status:w.consultationDetached?'cancelled':w.status,stage:w.stage,confirmationStage:w.confirmationStage,pool,message:w.consultationDetached?'已取消本咨询关联；原准备任务仍由其他咨询共用。':w.message,pauseReason:w.pauseReason,revision:w.revision,config:w.collectionPlan?.config||null,maxCost:w.maxCost,scope:w.scope,steps:w.steps,progress:w.progress||null,collectionTaskId:w.collectionTaskId,trainingJobId:w.trainingJobId,trainingArtifactId:w.trainingLinked?w.trainingArtifactId:null,semanticRunId:w.semanticRunId,updatedAt:w.updatedAt};
}
const needsSourceSummary=w=>w.workflowVersion===3&&w.status==='pending'&&w.confirmationStage==='candidates'&&!w.confirmedAt&&w.sourceSummaryVersion!==1;
export function refreshPreparationTurns(rows,preparations){
  const latest=new Map(preparations.map(a=>[a.id,a]));
  return rows.map(row=>{
    let turn=structuredClone(row.turn);
    const oldActions=[turn.result?.action,...(turn.result?.additionalActions||[])].filter(a=>a?.operation==='consultation_preparation');
    for(const old of oldActions){
      const action=latest.get(old.id);if(!action)continue;
      if(turn.result.action?.id===old.id)turn.result.action=action;
      if(turn.result.additionalActions)turn.result.additionalActions=turn.result.additionalActions.map(a=>a.id===old.id?action:a);
      if(turn.answer===old.message)turn.answer=action.message;
      if(turn.result.message===old.message)turn.result.message=action.message;
      for(const block of turn.blocks||[])if(block.type==='text'&&block.text===old.message)block.text=action.message;
      for(const gap of turn.result.gaps||[])if(gap.message===old.message)gap.message=action.message;
    }
    return {...row,turn};
  });
}

export function createConsultationPreparation({directory,repository,store,collection,training,semantic,pool,sourceProbe,candidateProbe,savedProbe,reuseProbe,now=Date.now,pollMs=5000}){
  const staged=!!sourceProbe&&!!candidateProbe;
  const locks=new Map(),deliveryControllers=new Map();let timer=null,started=false,scanning=false,deliver=null;
  const file=id=>{if(!/^[\w-]{1,100}$/.test(id||''))throw Error('准备任务 ID 无效');return path.join(directory,id+'.json');};
  const read=async id=>{try{return JSON.parse(await fs.readFile(file(id),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
  const save=async w=>{w.updatedAt=now();w.revision=(w.revision||0)+1;await fs.mkdir(directory,{recursive:true});await writeJsonAtomic(file(w.id),w);return w;};
  const exclusive=async(id,fn)=>{
    const p=(locks.get(id)||Promise.resolve()).catch(()=>{}).then(async()=>{
      await fs.mkdir(directory,{recursive:true});const lease=path.join(directory,digest(id)+'.lock');let handle;
      try{handle=await fs.open(lease,'wx');}catch(e){
        if(e.code!=='EEXIST')throw e;
        const recoveryFile=lease+'.recovery';let recovery;
        try{recovery=await fs.open(recoveryFile,'wx');}catch{}
        if(recovery)try{
          let owner;try{owner=JSON.parse(await fs.readFile(lease,'utf8'));}catch{}
          if(owner?.pid){let alive=true;try{process.kill(owner.pid,0);}catch(error){if(error.code==='ESRCH')alive=false;}
            if(!alive){await fs.unlink(lease);try{handle=await fs.open(lease,'wx');}catch{}}}
        }finally{await recovery.close();await fs.unlink(recoveryFile).catch(()=>{});}
        if(!handle)throw Error('准备流程正在由另一服务处理，请稍后刷新');
      }
      try{await handle.writeFile(JSON.stringify({pid:process.pid,at:now()}));return await fn();}finally{await handle.close();await fs.unlink(lease).catch(()=>{});}
    });locks.set(id,p);try{return await p;}finally{if(locks.get(id)===p)locks.delete(id);}
  };
  async function all(){let names;try{names=await fs.readdir(directory);}catch(e){if(e.code==='ENOENT')return [];throw e;}return Promise.all(names.filter(n=>/^[\w-]+\.json$/.test(n)).map(n=>read(n.slice(0,-5))));}
  async function validTask(w){
    if(w.consultationDetached){for(const s of await all())if(s.linkedPreparationId===w.id&&!terminal.has(s.status)){const r=await validTask(s);if(r)return r;}return null;}
    const r=await repository.read(w.conversationId);return r?.state.insightPending?.taskId===w.taskId||r?.state.preparationConsultations?.[w.taskId]?r:null;
  }
  const pause=async(w,message)=>{w.status='paused';
    if(message.includes('费用上限不足')){w.pauseReason='budget';if(!message.includes('新准备卡'))message+='。本卡暂不支持提高预算续跑；可取消后重新提出原咨询，在新准备卡调整上限并重新确认。';}
    w.message=message;return save(w);};
  async function collectionPlan(role,queries,changes={}){
    const cities=[...new Set(queries.flatMap(q=>q.filters?.city||[]))];
    const args={action:'create_start',label:role,keywords:[role],pace:'safe',...(cities.length?{cities}:{city_scope:'all'}),platform_scope:'all',...changes};
    const scope=args.cities?.join('、')||'全国所有已支持城市';
    const state={actions:[],history:[]};
    await collection.prepare(args,state,`创建并启动${role}采集任务，城市范围${scope}，${args.platform_scope==='all'?'全部平台':args.platforms.join('、')}`,{preservePending:true});
    const plan=state.actions.at(-1);if(!plan?.config)throw Error('无法建立可确认的采集范围');return plan;
  }
  async function lookup(role){
    if(!savedProbe)return {role,preparation:null,training:null};
    const assessment=await savedProbe(role),identity=assessment.identity;
    const rows=await all(),jobs=(await training.list()).jobs||[];
    const job=jobs.filter(j=>matchingRoleTraining(j,identity)).sort((a,b)=>String(b.updatedAt||b.createdAt).localeCompare(String(a.updatedAt||a.createdAt)))[0];
    const owner=job?rows.find(w=>w.trainingJobId===job.id&&!w.linkedPreparationId&&!w.externalTraining&&!terminal.has(w.status)):rows.filter(w=>matchingRolePreparation(w,identity)).sort((a,b)=>Number(!!b.confirmedAt)-Number(!!a.confirmedAt)||a.createdAt-b.createdAt)[0];
    const recoverable=roleNameKey(identity?.role)===roleNameKey(role)&&!!(job||owner||assessment.compatible&&canPrepareTraining(assessment));
    return {role,identity,assessment,recoverable,preparation:owner?{id:owner.id,conversationId:owner.conversationId,taskId:owner.taskId,status:owner.status,stage:owner.stage,revision:owner.revision}:null,training:job?{id:job.id,status:job.status,progress:job.progress||null,message:job.message,runId:job.runId||null}:null};
  }
  async function synchronizeLink(w){
    if(!w.linkedPreparationId&&!w.externalTraining)return false;
    if(terminal.has(w.status))return false;
    const previous=JSON.stringify(w),owner=w.linkedPreparationId?await read(w.linkedPreparationId):null;
    let job;
    if(owner){
      w.trainingJobId=owner.trainingJobId;
      for(const k of ['status','stage','confirmationStage','pauseReason','pool','message','progress'])w[k]=structuredClone(owner[k]);
      w.link={preparationId:owner.id,conversationId:owner.conversationId,taskId:owner.taskId,revision:owner.revision,shared:true};
      w.message='已关联原岗位准备任务。'+(owner.message||'');
      if(['cancelled','superseded'].includes(owner.status)){w.status='paused';w.confirmationStage=null;w.pauseReason='linked_owner_unavailable';w.message='原准备任务已停止，当前咨询未启动新的评估或训练。请重新查询岗位准备状态。';}
    }else if(w.linkedPreparationId){w.status='paused';w.pauseReason='linked_owner_unavailable';w.confirmationStage=null;w.message='原准备任务暂不可读取；未新建评估或训练。';}
    if(w.trainingJobId)job=(await training.list()).jobs.find(j=>j.id===w.trainingJobId);
    if(savedProbe){const {verifiedAt,...pool}=await savedProbe(w.role);w.pool=pool;}
    if(job){
      Object.assign(w,trainingLinkState(job,{assessment:w.pool}));w.trainingUsage=trainingPreparationUsage(job);w.link={...w.link,shared:true,trainingJobId:job.id,trainingStatus:job.status};
      const ready=await store.readiness({role:w.role},{schedule:false});
      if(ready.status==='ready'){w.status='completed';w.stage='publication';w.message='原任务的岗位数据已发布，可继续查询；本咨询的条件保持独立。';}
      await attachTraining(w);
    }else if(w.trainingJobId){
      w.status='paused';w.pauseReason='linked_training_unavailable';w.confirmationStage=null;w.progress=null;w.message='原训练任务暂不可读取，无法确认当前进度；未新建评估或训练。';
    }
    if(previous!==JSON.stringify(w))await save(w);return true;
  }
  async function associate(w){
    if(!savedProbe||terminal.has(w.status)||w.scopeChoice&&w.scopeDecision!=='prepare_target')return false;
    if(await synchronizeLink(w))return true;
    // Never rewrite an authorized operation or redirect its side effects.
    if(w.trainingJobId||w.collectionTaskId&&!w.collectionDone||w.semanticRunId||w.uncertain||w.confirmedAt&&!(w.status==='paused'&&(w.pauseReason==='candidate_probe'||w.stage==='candidate_evaluation')))return false;
    const found=await lookup(w.role);w.preparationIdentity=found.identity;
    if(found.identity?.role&&roleNameKey(found.identity.role)===roleNameKey(w.role)&&found.identity.role!==w.role){w.requestedRole??=w.role;w.role=found.identity.role;}
    if(found.training||found.preparation&&found.preparation.id!==w.id){
      if(found.preparation?.id!==w.id)w.linkedPreparationId=found.preparation?.id;
      if(found.training&&!w.linkedPreparationId){w.externalTraining=true;w.trainingJobId=found.training.id;}
      delete w.confirmedAt;delete w.authorizationHash;delete w.trainingConfirmedAt;delete w.trainingAuthorizationHash;
      w.pool=found.assessment;
      w.link={shared:true,...(found.preparation||{}),...(found.training?{trainingJobId:found.training.id}:{})};
      await save(w);await synchronizeLink(w);return true;
    }
    if(found.assessment.compatible&&canPrepareTraining(found.assessment)){
      w.workflowVersion=3;w.sourceSummaryVersion=1;
      w.pool=found.assessment;w.status='pending';w.stage='training_confirmation';w.confirmationStage='training';w.pauseReason=null;
      w.message=trainingPoolText(found.assessment)+' 已复用版本一致的疑似评估，请单独确认标注训练。';await save(w);return true;
    }
    return false;
  }
  async function propose({conversationId,taskId,role,queries,readiness}){
    const existing=(await all()).find(w=>w.conversationId===conversationId&&w.taskId===taskId&&roleNameKey(w.role)===roleNameKey(role));
    if(existing){if(!await associate(existing))await upgradePending(existing);return preparationCard(existing);}
    if(readiness.status==='scope_confirmation'){
      const choice=readiness.selection,options=await store.roleOptions();
      if(!options.some(o=>o.role_id===choice?.role_id&&o.name===choice.role))throw Error('相关分类器已不可用');
      const w={id:randomUUID(),conversationId,taskId,role,queries:structuredClone(queries),scopeQueryIdentity:scopeQueryIdentity(queries),scopeChoice:{role_id:choice.role_id,role:choice.role,reason:choice.reason},status:'pending',stage:'scope_confirmation',confirmationStage:'scope',maxCost:null,scope:{inputFile:'kb://all'},steps:['说明已有分类器的实际范围','由用户选择参考范围或保留原目标','保留原问题及其他独立需求'],createdAt:now(),revision:0,message:`当前没有可直接覆盖「${role}」的分类器。已有「${choice.role}」可供参考：${choice.reason} 是否按这个范围继续分析？也可保留「${role}」准备专用分类器。`};
      await save(w);return preparationCard(w);
    }
    if(savedProbe&&['classifier_missing','preparation_existing'].includes(readiness.status)){
      const w={id:randomUUID(),conversationId,taskId,role,queries:structuredClone(queries),status:'pending',stage:'confirmation',maxCost:null,createdAt:now(),revision:0,scope:{inputFile:'kb://all',sampleCount:500,semanticSampleCount:200},steps:['检查并关联原岗位准备任务','读取已有评估、训练及发布状态','保留本咨询的查询条件']};
      if(await associate(w))return preparationCard(w);
    }
    // Selection uncertainty permits linking verified existing work only.
    // Never turn this recovery path into a new evaluation or collection.
    if(readiness.status==='preparation_existing')throw Error('原准备记录已变化，请刷新后重试；未新建评估或训练');
    const preflight=readiness.status==='classifier_missing'?(staged?await readSources(role):await pool(role)):null,needsCollection=readiness.status==='data_missing'||readiness.status==='classifier_missing'&&(staged?preflight.needsCollection===true:!canPrepareTraining(preflight));
    const w={id:randomUUID(),conversationId,taskId,role,queries:structuredClone(queries),status:'pending',stage:'confirmation',maxCost:null,createdAt:now(),revision:0,
      scope:{inputFile:'kb://all',sampleCount:500,semanticSampleCount:200,trainingSource:'复用本机全岗位库，以确认的目标方向筛选；候选不等于目标岗位'},
      steps:['检查分类器和可查询岗位数据','核对可用正文及技能职责语义候选',...(needsCollection?['确认后补充采集']:[]),...(readiness.status==='classifier_missing'?['先评估TextCNN技能职责双路疑似量；达到143条后单独确认标注训练，正例125条才训练验收']:[]),'分类、按需提取技能职责并发布','统计分析并继续回答原问题'],
      confirmationStage:readiness.status==='classifier_missing'&&!needsCollection?'training':needsCollection?'collection':'analysis',pool:preflight,
      message:needsCollection?'现有可用样本或岗位数据不足，请确认补采范围；采集后重新检查样本，训练分类器需单独确认。':readiness.status==='classifier_missing'?`${trainingPoolText(preflight)}可确认准备训练；技能职责召回、标注和训练门槛仍须逐步通过。`:'复用现有分类器和岗位数据，准备完成后自动统计并继续回答原问题。',needsCollection};
    if(needsCollection)w.collectionPlan=await collectionPlan(role,queries);
    if(staged){w.workflowVersion=3;if(readiness.status==='classifier_missing')await sourceStage(w,preflight);}
    if(savedProbe)w.preparationIdentity=(await savedProbe(role)).identity;
    await save(w);return preparationCard(w);
  }
  async function readSources(role){return traceOperation('collection_source_history',{role},()=>sourceProbe(role),{runType:'tool'});}
  async function sourceStage(w,sources){
    w.workflowVersion=3;w.sourceSummaryVersion=1;w.pool=sources;w.sourceSnapshot=sources;w.stage='confirmation';
    w.steps=['读取历史采集检索词及来源快照','单独确认疑似数据量评估：TextCNN技能、职责 → 双路相似度调和平均 ≥ 0.36','疑似候选至少143条、可用样本至少500条后，单独确认标注与训练','标注正例至少125条后训练，完成后分类发布岗位快照','统计分析并继续回答原问题'];
    w.needsCollection=sources.needsCollection===true;
    w.confirmationStage=w.needsCollection?'collection':'candidates';
    w.status=w.needsCollection||sources.status==='sources_possible'?'pending':'paused';
    w.pauseReason=w.status==='paused'?'source_probe':null;
    w.message=sources.message;
    if(w.needsCollection)w.collectionPlan??=await collectionPlan(w.role,w.queries);
    else delete w.collectionPlan;
  }
  async function upgradePending(w){
    if(w.confirmationStage==='scope')return false;
    if(staged&&needsSourceSummary(w)){
      await sourceStage(w,await readSources(w.role));await save(w);return true;
    }
    if(!staged||w.workflowVersion===3||!['pending','awaiting_training'].includes(w.status)||w.trainingJobId)return false;
    const live=await store.readiness({role:w.role},{schedule:false});
    if(live.status!=='classifier_missing')return false;
    await sourceStage(w,await readSources(w.role));
    delete w.confirmedAt;delete w.trainingConfirmedAt;delete w.trainingAuthorizationHash;delete w.authorizationHash;
    await save(w);return true;
  }
  async function decide({conversationId,actionId,decision,revision,changes},{lockedRecord}={}){
    if(!['confirm','confirm_training','cancel','edit','recheck','accept_scope','prepare_target'].includes(decision))throw Error('准备操作无效');
    const known=await read(actionId);if(!known||known.conversationId!==conversationId)throw Error('准备卡不属于当前会话');
    if(known.linkedPreparationId||known.externalTraining){
      return exclusive('task:'+known.taskId,async()=>{
        const w=await read(actionId);if(!await validTask(w))throw Error('原咨询已变更，关联卡不可继续操作');
        if(decision==='cancel'){w.status='cancelled';w.message='已取消本咨询的关联；原岗位准备与训练任务继续保留。';await save(w);return preparationCard(w);}
        if(revision!==w.revision)throw Error('准备卡已更新，请刷新后核对原任务');
        if(decision==='recheck'){await synchronizeLink(w);return preparationCard(w);}
        if(!['confirm','confirm_training'].includes(decision)||!w.linkedPreparationId||w.trainingJobId)throw Error('请查看原训练任务，并在那里单独确认继续；未重复创建任务');
        const owner=await read(w.linkedPreparationId);
        if(!owner||owner.revision!==w.link?.revision)throw Error('原准备任务已更新，请刷新后核对确认范围');
        await decide({conversationId:owner.conversationId,actionId:owner.id,decision,revision:owner.revision});
        await synchronizeLink(w);return preparationCard(w);
      });
    }
    if(['accept_scope','prepare_target'].includes(decision)&&!lockedRecord)return repository.withLock(conversationId,async()=>decide({conversationId,actionId,decision,revision,changes},{lockedRecord:await repository.read(conversationId)}));
    if(decision==='cancel')deliveryControllers.get(known.taskId)?.abort(Error('用户取消准备与续答'));
    // A repeated confirmation shares the same in-process promise; disk state
    // owns the lasting idempotency when requests arrive after completion.
    return exclusive('task:'+known.taskId,async()=>{
      const w=await read(actionId);if(!w||w.conversationId!==conversationId)throw Error('准备卡不属于当前会话');
      if(w.confirmationStage==='scope'&&!['accept_scope','prepare_target','cancel'].includes(decision))throw Error('请先选择实际分析范围，尚不能确认评估或训练');
      if(['accept_scope','prepare_target'].includes(decision)&&w.scopeDecision===decision)return preparationCard(w);
      if(decision==='confirm'&&w.confirmedAt)return preparationCard(w);
      if(decision==='confirm_training'&&w.trainingConfirmedAt&&w.trainingAuthorizationHash===trainingAuthorization(w))return preparationCard(w);
      if(decision!=='cancel'&&revision!==w.revision)throw Error('准备卡已更新，请核对最新内容后操作');
      if(decision==='cancel'){
        if(terminal.has(w.status))return preparationCard(w);
        const subscribers=(await all()).some(s=>s.linkedPreparationId===w.id&&!terminal.has(s.status));
        if(subscribers){w.consultationDetached=true;await save(w);return preparationCard(w);}
        w.status='cancelled';w.message='已取消后续准备和自动续答。';await save(w);
        try{if(w.trainingJobId)await training.cancel(w.trainingJobId);if(w.semanticRunId){const s=await semantic.status('kb://all',w.role);if(s.run?.id===w.semanticRunId&&s.busy)await semantic.cancel();}
          if(w.collectionTaskId){const state={actions:[]};await collection.prepare({action:'pause',task_id:w.collectionTaskId},state,`暂停采集任务 ${w.collectionTaskId}`);await collection.execute(state.actions.at(-1));}
        }catch(e){w.message+='已启动步骤的停止结果需核对：'+clean(e);await save(w);}return preparationCard(w);
      }
      if(!await validTask(w))throw Error('原咨询已变更，旧准备卡不可继续执行');
      if(['accept_scope','prepare_target'].includes(decision)){
        if(w.status!=='pending'||w.confirmationStage!=='scope'||!w.scopeChoice)throw Error('当前没有待确认的统计范围');
        const record=lockedRecord;if(!record||record.id!==conversationId)throw Error('范围确认会话不可读取');
        const pending=record.state.userTasks?.tasks[w.taskId]?.consultation?.pending||record.state.preparationConsultations?.[w.taskId]?.pending||record.state.insightPending;
        if(pending?.taskId!==w.taskId||scopeQueryIdentity(pending.plan.queries.filter(q=>(q.requested_role||q.role)===w.role))!==w.scopeQueryIdentity)throw Error('原咨询范围已变化，旧确认不可沿用');
        const options=await store.roleOptions();if(!options.some(o=>o.role_id===w.scopeChoice.role_id&&o.name===w.scopeChoice.role))throw Error('候选分类器已不可用，请重新核对');
        w.scopeDecision=decision;
        if(decision==='accept_scope'){
          w.confirmedAt=now();w.authorizationHash=digest(authorization(w));w.status='checking';w.stage='scope_accepted';w.message=`已确认按「${w.scopeChoice.role}」的实际范围回答「${w.role}」咨询，不代表原目标全量统计。`;
        }else{
          if(await associate(w)){
            // The original role preparation owns its confirmation and progress.
          }else{
          const reused=reuseProbe?await reuseProbe(w.role,w.scopeChoice.role):null;
          if(canPrepareTraining(reused)){w.confirmedAt=now();w.authorizationHash=digest(authorization(w));await awaitTraining(w,reused);}
          else{await sourceStage(w,await readSources(w.role));w.message+=' '+(reused?.reuseNotice||'尚不能验证旧疑似评估适用于新目标，需要单独评估；未重新标注训练。');}
          }
        }
        await save(w);record.state.consultationScopes??={};record.state.consultationScopes[w.taskId]??={};record.state.consultationScopes[w.taskId][w.role]={...w.scopeChoice,actionId:w.id,decision,queryIdentity:w.scopeQueryIdentity};
        record.state.actions=[...(record.state.actions||[]).filter(a=>a.id!==w.id),preparationCard(w)];record.updated=now();await repository.write(record);return preparationCard(w);
      }
      if(await upgradePending(w))return preparationCard(w);
      if(decision==='confirm_training'){
        if(w.status!=='awaiting_training')throw Error('当前没有待确认的分类器训练');
        if(!canPrepareTraining(w.pool))throw Error('疑似数据量尚未达到标注准入，不能确认训练');
        if(w.authorizationHash!==digest(authorization(w)))throw Error('准备范围已变化，请重新确认方案');
        w.trainingConfirmedAt=now();w.trainingAuthorizationHash=trainingAuthorization(w);w.status='checking';w.stage='readiness';w.pauseReason=null;
        w.message='已确认训练；将重新核对样本，训练验收后自动统计并回答原问题';await save(w);return preparationCard(w);
      }
      if(decision==='edit'){
        if(w.status!=='pending'||!changes||Object.keys(changes).some(k=>!['cities','platforms','maxCost'].includes(k)))throw Error('只能调整未确认方案的城市、渠道和预算');
        const maxCost=Object.hasOwn(changes,'maxCost')?changes.maxCost:w.maxCost;preparationBudget(maxCost);
        if(changes.cities||changes.platforms){if(!w.collectionPlan)throw Error('此方案无需采集；没有可调整的采集范围');
          const c=w.collectionPlan.config;w.collectionPlan=await collectionPlan(w.role,w.queries,{cities:changes.cities??c.cities,platforms:changes.platforms??c.platforms,city_scope:'selected',platform_scope:'selected'});}
        w.maxCost=maxCost;await save(w);return preparationCard(w);
      }
      if(decision==='recheck'){
        if(w.status!=='paused')throw Error('当前无需恢复检查');
        if(staged&&w.pauseReason==='source_probe'){await sourceStage(w,await readSources(w.role));await save(w);return preparationCard(w);}
        if(w.pauseReason==='budget')throw Error('费用上限不足；请取消后重新提出原咨询，在新准备卡调整上限并重新确认');
        if(w.uncertain)throw Error('上次请求结果不确定，请先核对关联任务；不会自动重发');
        // Read existing job IDs again; never retry failed paid calls or create
        // another crawler from this action.
        w.status=w.collectionTaskId&&!w.collectionDone?'collecting':w.trainingJobId&&!w.trainingDone?'training':w.semanticRunId&&!w.semanticDone?'extracting':'checking';
        w.message='正在重新检查关联任务；不会重复启动失败请求';await save(w);return preparationCard(w);
      }
      if(w.status!=='pending')throw Error('此方案不能确认');
      if(w.confirmationStage==='training'&&!canPrepareTraining(w.pool))throw Error('疑似数据量尚未达到标注准入，不能确认训练');
      preparationBudget(w.maxCost);w.confirmedAt=now();w.authorization=structuredClone(authorization(w));w.authorizationHash=digest(w.authorization);
      if(w.confirmationStage==='training'){w.trainingConfirmedAt=now();w.trainingAuthorizationHash=trainingAuthorization(w);}
      w.status='checking';w.stage='readiness';w.message='已确认，将按实际缺口准备数据';await save(w);return preparationCard(w);
    });
  }
  async function dispatch(w,stage,fn){
    w.status='dispatching';w.stage=stage;w.message='正在提交'+stage;await save(w);
    try{return await fn();}catch(e){
      if(e.code==='PREPARATION_BUDGET_EXCEEDED'&&e.requestSent===false){w.uncertain=false;w.pauseReason='budget';await pause(w,clean(e)+'。本卡暂不支持提高预算续跑；可取消后重新提出原咨询，在新准备卡调整上限并重新确认。');}
      else{w.uncertain=true;await pause(w,'提交结果需要核对，未自动重试：'+clean(e));}return null;
    }
  }
  async function attachTraining(w){
    if(!w.trainingJobId||w.trainingLinked||w.consultationDetached)return;
    w.trainingArtifactId??=randomUUID();await save(w);
    try{
      await repository.withLock(w.conversationId,async()=>{
        const record=await validTask(w);if(!record)throw Error('原咨询已移除');
        const workspace=record.state.workspace??={};workspace.artifacts??=[];
        if(!workspace.artifacts.some(a=>a.id===w.trainingArtifactId))workspace.artifacts.unshift({id:w.trainingArtifactId,kind:'training',jobId:w.trainingJobId,role:w.role,title:w.role+' · 分类器训练',parentTaskId:w.taskId,createdAt:now()});
        await repository.write(record);
      });w.trainingLinked=true;await save(w);
    }catch{ /* A foreground turn can own the lease; retry the local link later. */ }
  }
  async function awaitTraining(w,available,{collectionStatus}={}){
    if(!canPrepareTraining(available))throw Error('疑似候选未通过准入，不能生成训练确认卡');
    w.pool=available;w.status='awaiting_training';w.stage='training_confirmation';w.confirmationStage='training';w.pauseReason=null;w.progress=null;
    w.message=`${collectionStatus&&collectionStatus!=='completed'?'采集暂未全部完成，已保存的数据可用于训练候选检查。':''}${trainingPoolText(available)}请确认准备训练；候选与标签达标、训练完成后自动分类、统计并回答原问题。`;
    await save(w);
  }
  async function awaitCandidates(w){
    w.status='pending';w.stage='confirmation';w.confirmationStage='candidates';w.pauseReason=null;
    w.message='已有采集数据可供检查。请先单独评估目标岗位的疑似数据量；本步骤不标注、不训练。';
    delete w.confirmedAt;delete w.authorizationHash;delete w.trainingConfirmedAt;delete w.trainingAuthorizationHash;
    await save(w);
  }
  async function tickOne(id){const known=await read(id);if(!known)return;return exclusive('task:'+known.taskId,async()=>{
    let w=await read(id);if(!w||terminal.has(w.status))return;
    if(w.linkedPreparationId||w.externalTraining){await synchronizeLink(w);return;}
    if(!w.confirmedAt)return;
    await attachTraining(w);if(w.status==='pending'||w.status==='paused'&&!collectionPause(w)&&!trainingPause(w))return;
    if(w.status==='delivering'){
      const r=await repository.read(w.conversationId),entry=r.turns.find(e=>e.turn.preparation_event_id===w.eventId);
      if(entry){w.status='completed';w.answerTurnId=entry.turn.turnId;w.message='原问题已续答';await save(w);}else{w.uncertain=true;await pause(w,'续答请求中断，结果待核对；未自动重复调用模型');}return;
    }
    if(!await validTask(w)){w.status='superseded';w.message='原咨询已变更，停止后续准备';await save(w);return;}
    if(w.authorizationHash!==digest(authorization(w))){await pause(w,'准备范围或费用限额与已确认快照不一致，需要新确认');return;}
    if(w.status==='dispatching'){w.uncertain=true;await pause(w,'服务中断时提交结果未落盘，请核对原任务；未重复提交');return;}
    try{
      if(w.scopeDecision==='accept_scope'){
        const live=await store.readiness({role:w.scopeChoice.role},{schedule:false});
        if(live.status==='classifier_missing')throw Error('已确认的分类器已不可用，请重新选择');
        if(live.status!=='ready'){if(live.status==='preparation_failed')throw Error(live.error||'分类数据发布失败');await store.refresh(w.scopeChoice.role);w.message='正在准备已确认范围的查询数据';await save(w);return;}
        w.status='ready';w.stage='answer';w.message=`已准备「${w.scopeChoice.role}」范围的数据，等待继续原问题`;await save(w);return;
      }
      if(trainingPause(w)){
        const job=(await training.list()).jobs.find(j=>j.id===w.trainingJobId);
        if(job?.savedAssessment){
          const before=JSON.stringify([w.message,w.progress,w.pool]);
          w.message=job.message;w.progress=job.progress;
          if(savedProbe){const {verifiedAt,...pool}=await savedProbe(w.role);w.pool=pool;}
          if(before!==JSON.stringify([w.message,w.progress,w.pool]))await save(w);
        }
        // Observe an already resumed job; never restart a failed paid request here.
        if(!job||!['preparing','drafting','retrieving','labeling','training','preparing_data','classifying','completed'].includes(job.status))return;
        w.status='training';w.pauseReason=null;w.message=job.message||'关联训练已恢复，正在核对进度';await save(w);
      }
      if(staged&&w.status==='checking'&&w.confirmationStage==='candidates'){
        w.stage='candidate_evaluation';w.message='正在评估疑似数据量；不会启动标注或训练';await save(w);
        const available=await traceOperation('collection_suspected_candidates',{role:w.role,sourceSnapshot:w.sourceSnapshot?.sourceRevision,threshold:.36,confirmed:true},()=>candidateProbe(w.role),{runType:'tool'});
        w.candidateUsage=sumPreparationUsage(w.candidateUsage,available.usage);w.pool=available;
        if(canPrepareTraining(available)){await awaitTraining(w,available);return;}
        if(available.needsCollection===true){
          w.collectionPlan=await collectionPlan(w.role,w.queries);w.needsCollection=true;w.collectionDone=false;
          w.status='pending';w.stage='confirmation';w.confirmationStage='collection';w.message=(available.message||'疑似候选不足')+' 请确认补充采集；本次尚未标注或训练。';
          delete w.confirmedAt;delete w.authorizationHash;await save(w);return;
        }
        w.pauseReason='candidate_probe';await pause(w,available.message||'疑似评估尚未完成，不能生成训练卡');return;
      }
      if(['collecting','training','publishing','awaiting_training'].includes(w.status)||collectionPause(w)){
        const live=await store.readiness({role:w.role},{schedule:false});
        if(live.status==='ready'){
          const available=await store.query({role:w.role,queries:w.queries},live.publication);
          if(available.length===w.queries.length&&available.every(e=>e.statistics.count>0&&(!['tasks','skills'].includes(e.metric)||e.statistics.tagged_count>0&&e.items?.length))){w.status='ready';w.stage='answer';w.message='已有可用发布数据，继续原问题';await save(w);return;}
        }
      }
      if(w.status==='awaiting_training')return;
      if(w.status==='collecting'||collectionPause(w)){
        const r=await collection.read('collection_task_status',{task_id:w.collectionTaskId},{}),t=r.task;
        if(!t||t.id!==w.collectionTaskId)throw Error('关联采集任务不可读取');
        w.progress={done:t.stored_rows||0,phase:'采集入库'};
        if(t.waiting_human||errors.has(t.status)){
          const cached=w.pool&&w.poolCollectionRows===w.progress.done&&now()-(w.poolCheckedAt||0)<30000;
          const available=cached?w.pool:await pool(w.role);
          w.pool=available;if(!cached){w.poolCollectionRows=w.progress.done;w.poolCheckedAt=now();}
          const live=await store.readiness({role:w.role},{schedule:false});
          if(staged&&t.status!=='cancelled'&&w.progress.done>0&&live.status==='classifier_missing'){w.collectionDone=true;w.collectionOutcome=t.status;await awaitCandidates(w);return;}
          if(t.status!=='cancelled'&&canPrepareTraining(available)&&live.status==='classifier_missing'){
            w.collectionDone=true;w.collectionOutcome=t.status;await awaitTraining(w,available,{collectionStatus:t.status});return;
          }
          w.pauseReason='collection';await pause(w,t.waiting_human?'采集等待登录或验证；已保留断点，当前关键词候选仍不足以准备训练':`采集${({paused:'已暂停',partial:'部分完成',failed:'失败',interrupted:'已中断',cancelled:'已取消'})[t.status]||'需要处理'}；已保留断点，当前关键词候选 ${available.candidates} 条、可用正文 ${available.usable} 条。恢复采集后将自动检查进度。`);return;
        }
        if(t.status!=='completed'){w.status='collecting';w.pauseReason=null;w.message='正在采集已确认范围';await save(w);return;}
        w.collectionDone=true;w.collectionOutcome='completed';w.status='checking';w.pauseReason=null;await save(w);
        if(staged&&(await store.readiness({role:w.role},{schedule:false})).status==='classifier_missing'){await awaitCandidates(w);return;}
        if((await store.readiness({role:w.role},{schedule:false})).status!=='classifier_missing')await store.refresh(w.role);
      }
      if(w.status==='training'){
        const job=(await training.list()).jobs.find(j=>j.id===w.trainingJobId);if(!job)throw Error('关联训练任务不可读取');
        w.trainingUsage=trainingPreparationUsage(job);w.progress=job.progress;w.message=job.message;
        if(errors.has(job.status)){await pause(w,job.message||'训练未通过，请查看关联任务');return;}
        if(job.status!=='completed'){await save(w);return;}w.trainingDone=true;w.status='checking';await save(w);
      }
      if(w.status==='extracting'){
        const s=await semantic.status('kb://all',w.role),run=s.run;
        if(!run||run.id!==w.semanticRunId)throw Error('职责提取任务发生变化，请核对');
        w.progress={done:run.processed||0,total:run.sampled||run.sampleCount,phase:'技能职责提取'};
        if(errors.has(run.status)){await pause(w,run.message||'职责提取失败');return;}
        if(run.status!=='completed'){w.message=run.message;await save(w);return;}w.semanticDone=true;w.status='checking';await save(w);
      }
      const readiness=await store.readiness({role:w.role},{schedule:false});
      if(readiness.status==='classifier_missing'){
        if(w.trainingDone){await pause(w,'训练记录已完成，但当前分类器未就绪；请核对启用版本');return;}
        const available=await pool(w.role);
        w.pool=available;
        if(!canPrepareTraining(available)){
          if(staged&&!w.collectionPlan){await awaitCandidates(w);return;}
          if(w.collectionDone||!w.collectionPlan){await pause(w,'当前可用样本不足，尚不能训练；请调整采集方案，原问题已保留');return;}
          const receipt=await dispatch(w,'collection',()=>collection.execute(w.collectionPlan));if(!receipt)return;
          w.collectionTaskId=receipt.task?.id;w.receipt=receipt;
          if(!w.collectionTaskId||receipt.status!=='submitted'){await pause(w,receipt.message||'采集启动尚未确认');return;}
          w.status='collecting';w.message='采集已提交';await save(w);return;
        }
        if(!w.trainingConfirmedAt||w.trainingAuthorizationHash!==trainingAuthorization(w)){await awaitTraining(w,available);return;}
        if((await training.list()).busy){w.message='等待当前训练结束';await save(w);return;}
        const job=await training.enqueue({taskId:'all',inputFile:'kb://all',role:w.role,keywords:w.role,rows:available.usable,label:w.role});
        w.trainingJobId=job.id;await save(w);await attachTraining(w);
        if(job.status==='queued'){
          const result=await dispatch(w,'training',()=>training.start(job.id,{confirmed:true,schemaBudget:preparationBudget(w.maxCost,.1),labelBudget:preparationBudget(w.maxCost,.6)}));if(!result)return;
        }
        w.status='training';w.message='正在标注、训练和验收';await save(w);return;
      }
      if(readiness.status==='preparation_failed'){await pause(w,'岗位分类或发布失败：'+(readiness.error||'请检查数据准备状态'));return;}
      if(readiness.status!=='ready'){
        if(w.status!=='publishing')await store.refresh(w.role);
        w.status='publishing';w.stage='publication';w.progress=readiness.preparation?.progress;w.message='分类器已可用，正在分类并发布岗位数据';await save(w);return;
      }
      if(w.needsCollection&&!w.collectionDone&&w.collectionPlan){
        const data=await store.query({role:w.role,queries:w.queries},readiness.publication);
        if(data.every(e=>!e.statistics.count)){
          const receipt=await dispatch(w,'collection',()=>collection.execute(w.collectionPlan));if(!receipt)return;
          w.collectionTaskId=receipt.task?.id;w.receipt=receipt;
          if(!w.collectionTaskId||receipt.status!=='submitted'){await pause(w,receipt.message||'采集启动尚未确认');return;}
          w.status='collecting';w.message='采集已提交';await save(w);return;
        }
      }
      const semanticQueries=w.queries.filter(q=>['skills','tasks'].includes(q.metric));
      if(semanticQueries.length){
        const results=await store.query({role:w.role,queries:semanticQueries},readiness.publication);
        const missing=results.some(r=>r.statistics.count>0&&!(r.statistics.tagged_count>0&&r.items?.length));
        if(missing&&!w.semanticDone){
          if((await semantic.status('')).busy||(await training.list()).busy){w.message='等待标注资源可用';await save(w);return;}
          const result=await dispatch(w,'extraction',()=>semantic.start({inputFile:'kb://all',role:w.role,sampleCount:w.scope.semanticSampleCount,budget:preparationBudget(w.maxCost,.2),shareConfirmed:true}));if(!result)return;
          w.semanticRunId=result.run?.id;if(!w.semanticRunId)throw Error('提取任务未返回 ID');w.status='extracting';w.message='正在补充技能与职责原文证据';await save(w);return;
        }
        if(missing)w.evidenceWarning='部分职责证据仍不足，续答会说明限制，不冒充完整结果';
      }
      w.status='ready';w.stage='answer';w.message=w.evidenceWarning||'数据已就绪，等待汇总原问题';w.progress=null;await save(w);
    }catch(e){await pause(w,clean(e));}
  });}
  async function deliverReady(){
    if(!deliver)return;
    const rows=await all(),groups=new Map();for(const w of rows)if(!terminal.has(w.status)&&!w.consultationDetached&&!w.linkedPreparationId&&!w.externalTraining){const key=w.conversationId+':'+w.taskId;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(w);}
    for(const group of groups.values()){
      const partialScope=group.some(w=>w.status==='ready'&&w.scopeDecision==='accept_scope');
      if(!partialScope&&group.some(w=>w.status!=='ready'))continue;
      const selected=group.filter(w=>w.status==='ready'),first=selected[0],eventId=first.taskId+':prepared:'+digest(selected.map(w=>w.id).sort()).slice(0,16);
      await exclusive('task:'+first.taskId,async()=>{
        const latest=(await all()).filter(w=>selected.some(s=>s.id===w.id));
        if(latest.some(w=>w.status!=='ready'||!w.confirmedAt||w.authorizationHash!==digest(authorization(w))))return;
        const group=latest;
        if(!await validTask(first))return;
        const controller=new AbortController();deliveryControllers.set(first.taskId,controller);
        for(const w of group){w.status='delivering';w.eventId=eventId;w.message='正在继续回答原问题';await save(w);}
        try{const turn=await deliver(group[0],{eventId,budget:preparationBudget(group[0].maxCost,.1),signal:controller.signal});
          for(const w of group){w.status='completed';w.answerTurnId=turn.turnId;w.answerStatus=turn.result?.status;w.message=turn.result?.status==='partial'?'已续答可用结果，仍有证据不足的部分；原需求保留':'已继续回答原问题';await save(w);}
        }catch(e){for(const w of group){
          if(String(e.message)==='该会话正在处理，请等待回答完成后再操作'){w.status='ready';w.message='等待当前对话完成后继续原问题';await save(w);}
          else{w.uncertain=true;await pause(w,'自动续答未完成，原问题保留：'+clean(e));}
        }}
        finally{deliveryControllers.delete(first.taskId);}
      });
    }
  }
  async function tick(){if(scanning)return;scanning=true;try{for(const w of await all())await tickOne(w.id);await deliverReady();}finally{scanning=false;}}
  async function status(conversationId){
    let rows=(await all()).filter(w=>w.conversationId===conversationId);
    // Older failed turns can have no card at all. Recover only their actual
    // pending task and saved selector outcome, without rerunning a model.
    const record=await repository.read(conversationId),pending=record?.state.insightPending;
    if(savedProbe&&pending?.taskId){
      const turn=[...(record.turns||[])].reverse().find(row=>row.turn?.result?.consultation_task_id===pending.taskId)?.turn;
      for(const selection of turn?.result?.role_selections||[]){
        if(!['failed','uncertain'].includes(selection.status)||rows.some(w=>w.taskId===pending.taskId&&roleNameKey(w.role)===roleNameKey(selection.target)))continue;
        const queries=pending.plan.queries.filter(q=>(q.requested_role||q.role)===selection.target);
        if(!queries.length||!(await lookup(selection.target)).recoverable)continue;
        await exclusive('role:'+selection.target,()=>exclusive('task:'+pending.taskId,async()=>{
          const current=await repository.read(conversationId);
          if(current?.state.insightPending?.taskId!==pending.taskId||JSON.stringify(current.state.insightPending.plan)!==JSON.stringify(pending.plan))return;
          await propose({conversationId,taskId:pending.taskId,role:selection.target,queries,readiness:{status:'preparation_existing',selection}});
        }));
      }
      rows=(await all()).filter(w=>w.conversationId===conversationId);
    }
    if(savedProbe)for(const row of rows)if(!terminal.has(row.status)&&await validTask(row))await exclusive('task:'+row.taskId,async()=>associate(await read(row.id)));
    if(staged)for(const row of (await all()).filter(w=>w.conversationId===conversationId&&!w.linkedPreparationId&&!w.externalTraining))if((needsSourceSummary(row)||row.workflowVersion!==3&&['pending','awaiting_training'].includes(row.status))&&await validTask(row))await exclusive('task:'+row.taskId,async()=>upgradePending(await read(row.id)));
    rows=(await all()).filter(w=>w.conversationId===conversationId);
    const ids=rows.map(w=>w.trainingJobId).filter(Boolean);
    if(ids.length&&training.usageRecords){const jobs=await training.usageRecords(ids);for(const w of rows)if(w.trainingJobId){const usage=trainingPreparationUsage(jobs.find(j=>j.id===w.trainingJobId));if(usage)w.trainingUsage=usage;}}
    const r=await repository.read(conversationId);return {managed:rows.some(w=>!r?.state.insightPending||w.taskId===r.state.insightPending.taskId),preparations:rows.map(preparationCard),automaticTurns:(r?.turns||[]).filter(e=>e.automatic&&e.turn.preparation_event_id).map(e=>e.turn)};
  }
  return {propose:(args)=>exclusive('role:'+args.role,()=>exclusive('task:'+args.taskId,()=>propose(args))),lookup,decide,status,tick,setDelivery(fn){deliver=fn;},start(){if(started)return;started=true;timer=setInterval(()=>void tick().catch(e=>console.error('[consultation-preparation]',clean(e))),pollMs);timer.unref();void tick().catch(()=>{});},close(){clearInterval(timer);started=false;for(const c of deliveryControllers.values())c.abort(Error('服务正在停止'));}};
}
