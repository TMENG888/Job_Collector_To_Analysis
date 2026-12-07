import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createInsightQueryAgent} from './fixture-consultation-selector.mjs';
import {contextState,commitContext,turnDomain} from './assistant_context.mjs';
import {consultationResumeIntent} from './consultation_task_context.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
const root='E:/Codex/temp/20261126-e06-context';await fs.mkdir(root,{recursive:true});
const role='浏览器自动化智能体',message='那刚才说的这个方向，现在可以看了吗？';
const plan={version:2,role,followup:false,queries:['count','tasks','salary'].map((metric,i)=>({id:'q'+(i+1),role,question:role+metric,metric,group:'none',filters:{}})),background:[]};
async function fixture({ready=false,phase='collection',actionStatus='pending',taskStatus='running',failure=false,readiness=null}={}){
 const directory=await fs.mkdtemp(root+'/test-'),repository=createAssistantSessionStore(directory,{protect:async(_op,text)=>text}),id=randomUUID(),aid=randomUUID(),tid=randomUUID(),seen=[];
 const action={id:aid,status:actionStatus,...(phase==='training'?{operation:'training',role,jobId:'train-id'}:{action:'create_start',receipt:{task:{id:'collect-id'}}}),expiresAt:Date.now()+100000};
 const task={id:tid,role,status:'waiting_for_data',relatedActions:[{actionId:aid,role,kind:phase}]};
 const state={consultationTask:task,insightPlan:plan,insightPending:{taskId:tid,plan,originalPlan:plan,completed:[],backgroundBlocks:[],tasks:plan.queries.map(q=>({...q,actionId:aid,phase})),message:'原问题',at:Date.now()},actions:phase==='collection'?[action]:[],workspace:{actions:phase==='training'?[action]:[]}};
 const first={turnId:randomUUID(),answer:'数据不足，补采待确认',result:{mode:phase==='collection'?'collection':'workspace',plan,coverage:[],action,consultation_task_id:tid}};
 await repository.write({id,created:1,updated:1,state,turns:[{at:1,message:'原问题',turn:first}]});
 const store={readiness:async(p,opts)=>{seen.push(['readiness',p.role,opts]);assert(p.queries.every(q=>q.role_id!==null));return readiness||{status:ready?'ready':'classifier_missing',publication:{id:'published'}};},query:async p=>{seen.push(['query',p.queries[0].metric]);return [{...p.queries[0],statistics:{count:10,salary_count:10,median:20,p25:10,p75:30,converted_count:0,tagged_count:10},items:p.queries[0].metric==='tasks'?[{name:'开发浏览器任务执行流程',count:8}]:[],provenance:{revision:'new',prepared_at:new Date().toISOString()}}];}};
 const collection={prepare:()=>{throw Error('no preparation on status check');},read:async(name,args)=>{seen.push([name,args]);if(failure)throw Error('timeout');return {task:{id:args.task_id,status:taskStatus,stored_rows:123}};}};
 const workspace={prepare:()=>{throw Error('no training on status check');},status:async()=>{seen.push(['training_status','train-id']);if(failure)throw Error('timeout');return {artifacts:[{kind:'training',jobId:'train-id',status:taskStatus,run:{progress:{done:30,total:100}}},{kind:'training',jobId:'other',status:'completed'}]};}};
 const agent=createInsightQueryAgent({repository,store,collection,workspace});
 return {repository,id,aid,tid,seen,agent};
}
test('support card keeps consultation primary and links domains without granting operations',async()=>{
 const f=await fixture(),r=await f.repository.read(f.id);assert.equal(r.state.contextMemory.activeDomain,'consultation');assert.equal(r.state.contextMemory.activeUserTask.id,f.tid);assert.equal(r.state.contextMemory.domains.collection.relatedActions[0].parentTaskId,f.tid);
 assert.equal(validateRecognizedIntent({type:'consultation_status',task_id:f.tid},{message,state:r.state}).resume_consultation,true);
 assert.throws(()=>validateRecognizedIntent({type:'consultation_status',task_id:'wrong'},{message,state:r.state}));
 assert.throws(()=>consultationResumeIntent(message,{}),/invalid_consultation_task_reference/);
});
test('E06 unconfirmed card reports actual status, retains tasks, creates no action',async()=>{
 const f=await fixture(),before=await f.repository.read(f.id),turn=await f.agent.run({conversationId:f.id,message},consultationResumeIntent(message,before.state));
 assert.match(turn.answer,/仍待确认，尚未启动/);assert.doesNotMatch(turn.answer,/查看.*还是.*启动/);assert.equal(turn.result.status,'partial');assert.deepEqual(f.seen.map(x=>x[0]),['readiness']);assert.equal(turn.result.related_statuses[0].actionId,f.aid);
 assert.deepEqual(turn.result.node_trace.map(n=>n.node),['validate_plan','select_roles','check_readiness','check_related_tasks','prepare_gap','validate_evidence']);
 const after=await f.repository.read(f.id);assert.equal(after.state.insightPending.plan.queries.length,3);assert.equal(after.state.actions.length,1);assert.equal(after.state.contextMemory.activeDomain,'consultation');assert.equal(after.state.insightPending.taskId,f.tid);
});
test('collection progress uses linked task ID, never unrelated focus',async()=>{
 const f=await fixture({actionStatus:'completed'}),r=await f.repository.read(f.id);r.state.collectionFocused='unrelated';await f.repository.write(r);
 const t=await f.agent.run({conversationId:f.id,message},consultationResumeIntent(message,r.state));assert.match(t.answer,/正在采集.*123/);assert.equal(f.seen[1][1].task_id,'collect-id');assert.equal((await f.repository.read(f.id)).state.collectionFocused,'unrelated');
});
test('training progress uses exact linked job ID and preserves original needs',async()=>{
 const f=await fixture({phase:'training',actionStatus:'submitted',taskStatus:'training'}),r=await f.repository.read(f.id),t=await f.agent.run({conversationId:f.id,message},consultationResumeIntent(message,r.state));assert.match(t.answer,/正在训练.*30\/100/);assert.equal(t.result.related_statuses[0].jobId,'train-id');assert.equal(t.result.coverage.length,3);
});
test('read failure never adopts historical completion or creates replacement cards',async()=>{
 const f=await fixture({actionStatus:'completed',failure:true}),r=await f.repository.read(f.id),t=await f.agent.run({conversationId:f.id,message},consultationResumeIntent(message,r.state));assert.match(t.answer,/状态暂时读取失败/);assert.equal(t.trace.find(x=>x.tool==='collection_task_status').status,'failed');
});
test('published data resumes all original metrics without waiting for collection or training',async()=>{
 const f=await fixture({ready:true,actionStatus:'completed',taskStatus:'running'}),r=await f.repository.read(f.id),t=await f.agent.run({conversationId:f.id,message},consultationResumeIntent(message,r.state));assert.equal(t.result.status,'ready');assert.deepEqual(f.seen.map(x=>x[0]),['readiness','query','query','query']);assert.deepEqual(t.result.evidence.map(e=>e.metric),['count','tasks','salary']);assert.equal((await f.repository.read(f.id)).state.insightPending,undefined);assert.equal(t.result.related_statuses.length,0);
});


test('newly published classifier clears historical missing-role marker, without widening the role',async()=>{
 const f=await fixture({ready:true}),r=await f.repository.read(f.id);
 for(const q of r.state.insightPending.plan.queries)q.role_id=null;await f.repository.write(r);
 const t=await f.agent.run({conversationId:f.id,message},consultationResumeIntent(message,r.state));assert.equal(t.result.status,'ready');assert(t.result.evidence.every(e=>e.role===role));
});
test('classifier completion still reports actual classification/publication progress',async()=>{
 const f=await fixture({phase:'training',actionStatus:'submitted',taskStatus:'completed',readiness:{status:'preparing',preparation:{status:'classifying',progress:{done:80,total:100}}}}),r=await f.repository.read(f.id);
 const t=await f.agent.run({conversationId:f.id,message},consultationResumeIntent(message,r.state));assert.match(t.answer,/分类器已可用.*正在对岗位分类.*80\/100/);assert.equal(t.result.status,'partial');assert(!f.seen.some(x=>x[0]==='query'));
});
test('cancelled and expired cards remain terminal on read-only status checks',async()=>{
 for(const expired of [false,true]){const f=await fixture({actionStatus:expired?'pending':'cancelled'}),r=await f.repository.read(f.id);if(expired){r.state.actions[0].expiresAt=1;await f.repository.write(r);}
 const t=await f.agent.run({conversationId:f.id,message},consultationResumeIntent(message,r.state));assert.match(t.answer,expired?/已过期/:/已取消/);assert.equal((await f.repository.read(f.id)).state.actions.length,1);assert.equal(t.result.action,undefined);}
});
test('legacy mispartition is repaired only for a consultation support-card turn',async()=>{
 const {createChatAgent}=await import('./job_assistant_chat.mjs');
 const f=await fixture(),r=await f.repository.read(f.id);r.state.contextMemory.activeDomain='collection';await f.repository.write(r);
 let calls=0;
 const chat=createChatAgent({repository:f.repository,intentRecognition:true,getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'}),fetcher:async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({type:'consultation_status'})}}],usage:{prompt_tokens:1,completion_tokens:1}});}});
 try{const body=await chat.prepareIntent({conversationId:f.id,message});assert.equal(calls,1);assert.equal(chat.semanticIntent(body).resume_consultation,true);assert.equal(chat.semanticIntent(body).contextUpdate.activeDomain,'consultation');}finally{chat.close();}
});


test('confirming a linked support action keeps primary consultation, explicit task management still switches',async()=>{
 const {publicCollectionAction}=await import('./job_assistant_collection.mjs');
 const a=publicCollectionAction({id:'a',action:'create_start',status:'submitted',parentTaskId:'main'});assert.equal(a.parentTaskId,'main');
 for(const message of ['确认执行采集方案','取消采集方案','确认执行任务'])assert.equal(turnDomain({message,turn:{result:{mode:'collection',action:a}}}),'consultation');
 assert.equal(turnDomain({message:'看看采集任务进度',turn:{result:{mode:'collection',action:a},intent_recognition:{route:'collection'}}}),'collection');
});
