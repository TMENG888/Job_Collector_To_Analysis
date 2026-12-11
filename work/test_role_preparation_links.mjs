import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createConsultationPreparation} from './consultation-preparation.mjs';
import {createTargetTrainingReadiness} from './target-training-readiness.mjs';
import {matchingRoleTraining} from './role-preparation-links.mjs';
import {completedCollectionRead} from './collection-result-recovery.mjs';
import {preparationCardHtml} from '../job_collector_ui/public/consultation-preparation.js';
import {createInsightSupervised} from './insight-supervised.mjs';
import {createChatAgent} from './job_assistant_chat.mjs';
import {createCollectionControl,collectionOnlyIndex} from './job_assistant_collection.mjs';

const root=process.env.ROLE_LINK_TEST_DIR||'E:/Codex/work/2026-12-11-shared-role-preparation/tests';
await fs.mkdir(root,{recursive:true});
const identity={role:'对话系统工程',scope:'kb://all',sampleCount:500,schema:'schema-v1',schemaId:'schema-id'};
const versions={scope:'scope-v1',schema:'schema-v1',index:10,extractor:'textcnn-v1',embedding:'embedding-v1',policy:'policy-v1'};
const assessment={role:identity.role,status:'ready',identity,versions,compatible:true,canPrepare:true,sufficient:true,requiresSemanticRecall:false,usable:10000,candidates:300,annotationReadiness:{ready:true},usage:{input:0,output:0,estimate:0},checkedAt:'2026-12-11T00:00:00Z'};
const job=()=>({id:'original-training',role:identity.role,inputFile:'kb://all',trainingScope:'all',sampleCount:500,schemaId:identity.schemaId,status:'needs_validation',progress:null,message:'等待索引完成'});
async function fixture({jobs=[],saved=assessment}={}){
  const directory=await fs.mkdtemp(path.join(root,'links-')),records=new Map(),calls=[];
  const repository={read:async id=>structuredClone(records.get(id)),write:async r=>records.set(r.id,structuredClone(r)),withLock:async(id,fn)=>fn()};
  const state={ready:false,jobs,saved};
  const options={directory,repository,savedProbe:async()=>structuredClone(state.saved),pool:async()=>{calls.push('pool');return assessment;},
    store:{readiness:async()=>({status:state.ready?'ready':'classifier_missing'})},
    training:{list:async()=>({jobs:state.jobs,busy:false}),cancel:async()=>calls.push('cancel'),start:async()=>calls.push('start'),enqueue:async()=>calls.push('enqueue')},
    semantic:{},collection:{},sourceProbe:async()=>{calls.push('sources');return {status:'sources_possible',message:'请确认评估'};},candidateProbe:async()=>{calls.push('evaluate');return assessment;}};
  let manager=createConsultationPreparation(options);
  async function propose({conversationId=randomUUID(),taskId=randomUUID(),queries=[{id:'q1',role:identity.role,metric:'skills',question:'后端接口框架有哪些？',filters:{city:['合肥']},keyword_search:{categories:['web_framework']},view:'text'}]}={}){
    const record=records.get(conversationId)||{id:conversationId,state:{preparationConsultations:{}},turns:[]};
    record.state.preparationConsultations[taskId]={pending:{taskId,plan:{queries}}};await repository.write(record);
    const card=await manager.propose({conversationId,taskId,role:identity.role,queries,readiness:{status:'classifier_missing'}});
    return {card,conversationId,taskId,decide:(decision,revision=card.revision)=>manager.decide({conversationId,actionId:card.id,decision,revision})};
  }
  return {state,calls,options,propose,records,get manager(){return manager;},restart(){manager=createConsultationPreparation(options);}};
}

test('another consultation links the original paused training and keeps its own query contract',async()=>{
  const f=await fixture({jobs:[job()]});const a=await f.propose();
  assert.equal(a.card.trainingJobId,'original-training');assert.equal(a.card.status,'paused');assert.equal(a.card.confirmationStage,null);
  assert.equal(a.card.link.trainingStatus,'needs_validation');assert(a.card.trainingArtifactId);
  assert(!f.calls.length);const w=JSON.parse(await fs.readFile(path.join(f.options.directory,a.card.id+'.json'),'utf8'));
  assert.deepEqual(w.queries[0].keyword_search,{categories:['web_framework']});assert.deepEqual(w.queries[0].filters,{city:['合肥']});assert.equal(w.queries[0].view,'text');
  assert.match(preparationCardHtml(a.card),/原任务进度/);assert.match(preparationCardHtml(a.card),/刷新原任务状态/);
  assert(!/data-preparation-action="confirm"[^>]*>/.test(preparationCardHtml(a.card).replace(/<button[^>]* hidden[^>]*>[\s\S]*?<\/button>/g,'')));
});
test('cross-chat task links persist across restart, follow real job progress and publication, with no retry',async()=>{
  const f=await fixture({jobs:[job()]}),a=await f.propose(),b=await f.propose();f.restart();
  f.state.jobs[0].status='labeling';f.state.jobs[0].progress={done:88,total:500};await f.manager.tick();
  const card=(await f.manager.status(b.conversationId)).preparations[0];assert.equal(card.trainingJobId,a.card.trainingJobId);assert.equal(card.status,'training');assert.equal(card.progress.done,88);
  f.state.jobs[0].status='completed';await f.manager.tick();assert.equal((await f.manager.status(b.conversationId)).preparations[0].status,'publishing');
  f.state.ready=true;await f.manager.tick();assert.equal((await f.manager.status(b.conversationId)).preparations[0].status,'completed');assert(!f.calls.length);
});
test('cancel a subscriber does not cancel another consultation training',async()=>{
  const f=await fixture({jobs:[job()]}),a=await f.propose(),b=await f.propose();await a.decide('cancel');await f.manager.tick();
  assert.equal((await f.manager.status(b.conversationId)).preparations[0].status,'paused');assert(!f.calls.includes('cancel'));
});
test('compatible assessment is reused with separate training confirmation; concurrent consultations share one owner',async()=>{
  const f=await fixture();const [a,b]=await Promise.all([f.propose(),f.propose()]);
  assert.equal(a.card.confirmationStage,'training');assert.equal(b.card.link.preparationId,a.card.id);assert.equal(b.card.confirmationStage,'training');
  assert(!f.calls.length);await b.decide('confirm');
  const owner=(await f.manager.status(a.conversationId)).preparations[0];assert.equal(owner.status,'checking');assert(!f.calls.includes('start'));
});
test('cancelling original consultation keeps a training job shared by another consultation',async()=>{
  const f=await fixture(),a=await f.propose(),b=await f.propose();
  const file=path.join(f.options.directory,a.card.id+'.json'),w=JSON.parse(await fs.readFile(file,'utf8'));w.trainingJobId='original-training';w.status='training';await fs.writeFile(file,JSON.stringify(w));f.state.jobs=[job()];
  await a.decide('cancel');await f.manager.tick();assert(!f.calls.includes('cancel'));assert.equal((await f.manager.status(b.conversationId)).preparations[0].trainingJobId,'original-training');
});
test('stale assessment cannot admit training and training of another schema or scope is never linked',async()=>{
  for(const patch of [{schemaId:'another-schema'},{inputFile:'kb://task/other',trainingScope:'dataset'},{sampleCount:400},{role:'另一方向'}]){
    assert.equal(matchingRoleTraining({...job(),...patch},identity),false);
    const f=await fixture({jobs:[{...job(),...patch}],saved:{...assessment,compatible:false,sufficient:false,canPrepare:false,stale:true}}),a=await f.propose();
    assert.equal(a.card.trainingJobId,undefined);assert.equal(a.card.confirmationStage,'candidates');assert(f.calls.includes('sources'));assert(!f.calls.includes('evaluate'));
  }
});
test('first schema draft can be observed before a schema ID exists, without merging different keyword definitions',()=>{
  const fresh={...identity,schema:null,schemaId:null},draft={...job(),schemaId:null,status:'drafting',keywords:identity.role};
  assert.equal(matchingRoleTraining(draft,fresh),true);
  assert.equal(matchingRoleTraining({...draft,keywords:'另一个细分职业'},fresh),false);
});
test('old unconfirmed duplicate card is associated lazily without rewriting its question or starting training',async()=>{
  const f=await fixture({saved:{...assessment,compatible:false,sufficient:false}}),a=await f.propose();f.state.jobs=[job()];
  const card=(await f.manager.status(a.conversationId)).preparations[0];assert.equal(card.id,a.card.id);assert.equal(card.trainingJobId,'original-training');assert.equal(card.confirmationStage,null);
  assert.equal(f.calls.filter(c=>c==='sources').length,1);assert(!f.calls.includes('start'));
});
test('finished supplement collection does not prevent linking a paused evaluation, but live collection stays isolated',async()=>{
  for(const done of [true,false]){
    const f=await fixture({saved:{...assessment,compatible:false,sufficient:false}}),a=await f.propose();
    const file=path.join(f.options.directory,a.card.id+'.json'),w=JSON.parse(await fs.readFile(file,'utf8'));
    Object.assign(w,{collectionTaskId:'old-collection',collectionDone:done,status:'paused',stage:'candidate_evaluation',pauseReason:'candidate_probe',confirmedAt:Date.now()});await fs.writeFile(file,JSON.stringify(w));
    f.state.jobs=[job()];const card=(await f.manager.status(a.conversationId)).preparations[0];
    assert.equal(card.trainingJobId,done?'original-training':undefined);assert(!f.calls.includes('start'));
  }
});
test('saved assessment read checks every version and never performs full candidate scoring',async()=>{
  const directory=await fs.mkdtemp(path.join(root,'saved-')),folder=path.join(directory,createHash('sha256').update(JSON.stringify(identity.role)).digest('hex'));await fs.mkdir(folder);
  await fs.writeFile(path.join(folder,'latest.json'),JSON.stringify({...assessment,threshold:.36,usage:{input:500,output:20,estimate:.01}}));
  let current={...versions};const service={schemas:{status:async()=>({approved:{id:identity.schemaId,sha256:identity.schema}})},samplingIdentity:async()=>({versions:current,threshold:.36}),previewSampling:async()=>assert.fail('must not score'),prepareSampling:async()=>assert.fail('must not prepare')};
  const reader=createTargetTrainingReadiness({directory,service,history:async()=>assert.fail('must not probe sources'),modelFactory:()=>assert.fail('must not call model')});
  const good=await reader.readSaved(identity.role);assert.equal(good.compatible,true);assert.equal(good.sufficient,true);assert.equal(good.usage.input,0);assert.equal(good.incurredUsage.input,500);
  for(const key of Object.keys(versions)){current={...versions,[key]:'changed'};const stale=await reader.readSaved(identity.role);assert.equal(stale.stale,true,key);assert.equal(stale.sufficient,false);assert.equal(stale.candidates,300);assert.equal(stale.assessmentStatus,'ready');}
});
test('completed slow reads survive model timeout but failed writes do not become success',()=>{
  const read={mode:'collection',status:'ready',operation_kind:'read',candidate_readiness:assessment};
  assert.equal(completedCollectionRead([read]),read);
  assert.equal(completedCollectionRead([read,{mode:'collection',status:'failed',operation_kind:'write_proposal'}]),null);
  assert.equal(completedCollectionRead([{...read,status:'failed'}]),null);
});
test('persistent scope manifest avoids reading JD bodies after restart, and changed sources require verification',async()=>{
  const directory=await fs.mkdtemp(path.join(root,'identity-'));let revision='v1',reads=0;
  const opts={directory,sourceRevision:async()=>revision,schemas:{status:async()=>({approved:{id:identity.schemaId,sha256:identity.schema}})},readRows:async()=>{reads++;return {total:1,rows:[{job_name:'对话系统开发',job_description:'负责服务接口、系统架构和工程实现。'.repeat(15)}]};},semanticRecall:{identity:async()=>({...versions,threshold:.36})}};
  const a=createInsightSupervised(directory,opts);
  await assert.rejects(a.samplingIdentity('kb://all',identity.role),/只读查询不会重新扫描正文/);assert.equal(reads,0);
  const first=await a.samplingIdentity('kb://all',identity.role,{allowScopeScan:true});assert.equal(reads,1);
  const second=await createInsightSupervised(directory,opts).samplingIdentity('kb://all',identity.role);assert.equal(second.versions.scope,first.versions.scope);assert.equal(reads,1);
  revision='v2';await assert.rejects(a.samplingIdentity('kb://all',identity.role),/只读查询不会重新扫描正文/);assert.equal(reads,1);
});
test('actual model loop preserves a completed assessment read when the following model request times out',async()=>{
  let calls=0;
  const control=createCollectionControl({baseUrl:'http://127.0.0.1:8789',candidateReadiness:async()=>({...assessment,message:'已有评估：疑似300条，样本准入通过。'}),rolePreparation:async()=>({training:{id:'original-training',status:'needs_validation'}})});
  const agent=createChatAgent({collectionControl:control,getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'}),fetcher:async()=>{
    if(++calls===1)return Response.json({choices:[{message:{tool_calls:[{id:'read',type:'function',function:{name:'collection_suspected_candidates',arguments:JSON.stringify({role:identity.role})}}]}}]});
    throw Object.assign(Error('simulated composition timeout'),{name:'TimeoutError'});
  }});
  try{
    const turn=await agent.run(collectionOnlyIndex,{message:'查看采集任务列表'});
    assert.equal(calls,2);assert.equal(turn.result.status,'ready');assert.equal(turn.result.role_preparation.training.id,'original-training');
    assert.equal(turn.model_run.completed_read_preserved,true);assert.equal(turn.task.status,'completed');assert.match(turn.answer,/疑似300条/);assert.doesNotMatch(turn.answer,/采集工具未成功/);
  }finally{agent.close();}
});
