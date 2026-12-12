import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {createConsultationPreparation} from './consultation-preparation.mjs';
import {consultationRoleId} from './consultation-role-options.mjs';

async function fixture({known=true,jobPresent=true}={}){
 const root='E:/Codex/temp/20261212-consultation-recovery';await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(root+'/case-');
 const role='运行平台工程',other='技术支持',options=[{name:'平台/云计算',role_id:consultationRoleId('平台/云计算')},{name:other,role_id:consultationRoleId(other)}];
 const records=new Map();const repository={read:async id=>structuredClone(records.get(id)),write:async r=>records.set(r.id,structuredClone(r)),withLock:async(_id,fn)=>fn(),metadata:r=>({id:r.id})};
 let calls=0,paid=0,sourceReads=0,enabled=known;
 const forbidden=async()=>{paid++;throw Error('must not start paid or collection work');};
 const identity={role,scope:'kb://all',sampleCount:500,schema:'hash',schemaId:'schema'};
 const assessment=()=>({role,identity,compatible:enabled,sufficient:enabled,candidates:600,usable:2000,annotationReadiness:{ready:enabled},versions:{schema:'hash'}});
 const job={id:'original-job',role,inputFile:'kb://all',trainingScope:'all',sampleCount:500,schemaId:'schema',status:'awaiting_confirmation',message:'疑似数据 600 条，已达标。待确认继续训练。'};
 const training={list:async()=>({jobs:enabled&&jobPresent?[job]:[]}),start:forbidden,enqueue:forbidden};
 const store={roleOptions:async()=>options,readiness:async p=>p.role===role?{status:'classifier_missing'}:{status:'ready',publication:{id:'v'}},query:async p=>p.queries.map(q=>({...q,items:[{name:'日志分析',count:8}],statistics:{count:10,keyword_document_count:10},provenance:{generation:'v'}}))};
 const preparation=createConsultationPreparation({directory:dir,repository,training,store,savedProbe:async()=>assessment(),sourceProbe:async()=>{sourceReads++;throw Error('must not create new assessment');},candidateProbe:forbidden});
 const decision=(target_id,status,role_id=null)=>({target_id,status,role_id,reason:'范围复核'});
 const replies=[[decision('t1','unmatched'),decision('t2','matched',options[1].role_id)],[decision('t1','matched',options[0].role_id)],[decision('t1','unmatched')]];
 const fetcher=async()=>{calls++;assert(replies.length,'unexpected model request');return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({selections:replies.shift()})}}],usage:{prompt_tokens:1,completion_tokens:1}});};
 const agent=createTaskQueryAgent({repository,preparation,store,workspace:{},collection:{},reviewGoals:async({plan})=>plan,getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'}),fetcher});
 const queries=[{id:'q1',role,metric:'skills',question:'第一方向技能',group:'none',filters:{},keyword_view:'text'},{id:'q2',role,metric:'tasks',question:'第一方向职责',group:'none',filters:{},keyword_view:'text'},{id:'q3',role:other,metric:'skills',question:'第二方向技能',group:'none',filters:{},keyword_view:'text'}];
 const plan={version:2,role,followup:false,queries,background:[],answer_goals:[{id:'g1',kind:'relationship',question:'两个方向的联系',query_ids:['q1','q2','q3']}]};
 return {role,dir,records,repository,preparation,plan,agent,run:()=>agent.run({message:'两个方向的联系'},{route:'career',plan}),enable:()=>{enabled=true;},stats:()=>({calls,paid,sourceReads})};
}

test('actual conflicting selector reviews still link the existing original training task',async()=>{
 const f=await fixture(),turn=await f.run();
 assert.equal(turn.result.role_selections[0].status,'uncertain');assert.equal(turn.result.role_selections[0].verification,'disagreement');
 assert.equal(turn.result.action.trainingJobId,'original-job');assert.equal(turn.result.action.link.trainingStatus,'awaiting_confirmation');
 assert.equal(turn.result.coverage.find(q=>q.id==='q1').status,'blocked');
 assert.equal(turn.trace.filter(t=>t.tool==='lookup_existing_preparation').length,1);
 assert(!turn.blocks.some(b=>['chart','selected_chart'].includes(b.type)));assert.doesNotMatch(turn.answer,/日志分析|查询暂未成功|已有结果可以先作参考/);
 assert.deepEqual(f.stats(),{calls:3,paid:0,sourceReads:0});
});

test('compatible assessment without a training job offers confirmation without running evaluation',async()=>{
 const f=await fixture({jobPresent:false}),turn=await f.run();
 assert.equal(turn.result.action.confirmationStage,'training');assert.equal(turn.result.action.pool.candidates,600);assert.equal(turn.result.action.trainingJobId,undefined);
 assert.deepEqual(f.stats(),{calls:3,paid:0,sourceReads:0});
});

test('unknown or stale assessment does not convert selection uncertainty into classifier missing',async()=>{
 const f=await fixture({known:false}),turn=await f.run();
 assert.equal(turn.result.action,undefined);assert.equal(turn.result.role_selections[0].status,'uncertain');
 await assert.rejects(()=>f.preparation.propose({conversationId:turn.conversationId,taskId:turn.result.consultation_task_id,role:f.role,queries:f.plan.queries.slice(0,2),readiness:{status:'preparation_existing'}}),/原准备记录已变化/);
 assert.deepEqual(f.stats(),{calls:3,paid:0,sourceReads:0});
});

test('historical pending turn regains an omitted action, while cancellation remains cancelled',async()=>{
 const f=await fixture({known:false}),turn=await f.run();f.enable();
 const state=await f.agent.continuation(turn.conversationId),card=state.preparations[0];
 assert.equal(card.trainingJobId,'original-job');assert.equal(card.trainingArtifactId!=null,true);assert.equal(state.managed,true);
 assert.equal((await f.agent.continuation(turn.conversationId)).preparations[0].id,card.id);
 await f.preparation.decide({conversationId:turn.conversationId,actionId:card.id,decision:'cancel',revision:card.revision});
 const cancelled=await f.agent.continuation(turn.conversationId);assert.equal(cancelled.preparations.length,1);assert.equal(cancelled.preparations[0].status,'cancelled');
 assert.deepEqual(f.stats(),{calls:3,paid:0,sourceReads:0});
});

test('historical selector failures cannot recover a replaced pending task',async()=>{
 const f=await fixture({known:false}),turn=await f.run();f.enable();
 const record=await f.repository.read(turn.conversationId);record.state.insightPending.taskId='replacement';await f.repository.write(record);
 assert.equal((await f.preparation.status(turn.conversationId)).preparations.length,0);assert.deepEqual(f.stats(),{calls:3,paid:0,sourceReads:0});
});
