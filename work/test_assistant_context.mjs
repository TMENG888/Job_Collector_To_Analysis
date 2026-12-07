import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {contextState,commitContext,routingContext,entryId} from './assistant_context.mjs';
import {compactRoutingContext} from './assistant_context_compaction.mjs';
import {validateRecognizedIntent,recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {reviseConversation,conversationSnapshot} from './assistant_message_revision.mjs';
import {createChatAgent} from './job_assistant_chat.mjs';
const protect=async(op,v)=>op==='encrypt'?Buffer.from(v).toString('base64'):Buffer.from(v,'base64').toString();
const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'};
const plan=(metric='distribution',cities=['广州','深圳'])=>({version:2,role:'爬虫/数据采集',followup:false,queries:[{id:'q1',role:'爬虫/数据采集',question:'岗位情况',metric,group:metric==='distribution'?'city':'none',filters:{city:cities}}],background:[]});
const row=(i,mode='consultation')=>({at:i,message:'用户'+i,turn:{turnId:randomUUID(),answer:'回答'+i,result:{mode,sources:[]}},context:{insightPlan:plan()}});
const response=content=>Response.json({choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:20}});

test('career legacy followup is normalized; typed consultation excludes crawler operation',()=>{
 const state={insightPlan:plan()};
 for(const value of [{route:'career',action:'followup',plan:{...plan('salary'),followup:true,queries:[{...plan('salary').queries[0],filters:{}}]}},{type:'consultation',relation:'followup',plan:plan('salary')}]){
   const result=validateRecognizedIntent(value,{message:'两个城市分别的薪资是多少呢',state});
   assert.equal(result.route,'career');assert.deepEqual(result.plan.queries.map(q=>q.filters.city),[['广州'],['深圳']]);assert.ok(result.plan.queries.every(q=>q.metric==='salary'&&q.group==='none'));
 }
 assert.throws(()=>validateRecognizedIntent({type:'consultation',relation:'followup',operation:'resume',plan:plan()},{message:'薪资'}),/invalid_intent_contract/);
 assert.throws(()=>validateRecognizedIntent({type:'consultation',relation:'followup'},{message:'薪资'}),/invalid_context_relation/);
 assert.throws(()=>validateRecognizedIntent({type:'matching'},{message:'匹配'}),/invalid_workspace_intent/);
});
test('explicit clearing and replacement do not resurrect old city or role',()=>{
 const state={insightPlan:plan()};
 const query=filters=>validateRecognizedIntent({type:'consultation',relation:'followup',plan:{...plan('salary'),queries:[{...plan('salary').queries[0],filters}]}},{message:'全国呢',state}).plan.queries[0];
 assert.deepEqual(query({city:[],province:[]}).filters,{});assert.deepEqual(query({city:['深圳']}).filters.city,['深圳']);
 const p=plan('salary');p.role='后端开发';p.queries[0]={...p.queries[0],role:p.role,filters:{}};
 assert.deepEqual(validateRecognizedIntent({type:'consultation',relation:'new',plan:p},{message:'后端开发呢',state}).plan.queries[0].filters,{});
});
test('partitions retain consultation through collection and training, with condition provenance',()=>{
 const first=row(1);const record={state:{insightPlan:plan()},turns:[first]};commitContext(record,null);
 const source=record.state.contextMemory.domains.consultation.conditions['q1.city'].sourceTurnId;
 const prior=structuredClone(record);record.turns.push(row(2,'collection'),{...row(3,'workspace'),turn:{turnId:randomUUID(),answer:'等待确认',result:{mode:'workspace',action:{operation:'training',id:'training'}}}});record.state.collectionFocused='task-a';commitContext(record,prior);
 assert.equal(record.state.contextMemory.activeDomain,'training');assert.equal(record.state.contextMemory.domains.collection.focusedTaskId,'task-a');
 assert.equal(record.state.contextMemory.domains.consultation.conditions['q1.city'].sourceTurnId,source);
 assert.deepEqual(routingContext(record.state,'工资呢').previous_query_plan,plan());
 assert.equal(routingContext({},'两个城市').previous_query_plan,null);
});
test('legacy v1 query plans without per-query roles migrate without rewriting source data',()=>{
 const oldPlan={role:'爬虫/数据采集',queries:[{id:'q1',metric:'salary',filters:{city:['广州']}}]};
 const record={state:{insightPlan:oldPlan},turns:[{at:1,message:'旧问题',turn:{answer:'旧回答'},context:{insightPlan:oldPlan}}]};
 commitContext(record,null);assert.equal(record.state.contextMemory.domains.consultation.conditions['q1.role'].value,'爬虫/数据采集');
 assert.equal(record.turns[0].context.insightPlan.queries[0].role,undefined);
});
test('encrypted archive survives restart, supports bounded reads and isolates deleted sessions',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'context-archive-'));const repo=createAssistantSessionStore(directory,{protect});
 const id=randomUUID(),rows=Array.from({length:83},(_,i)=>row(i));rows[0].turn.result.sources=[{key:'a',title:'A'},{key:'b',title:'B'}];
 const record={id,updated:83,state:{},turns:rows};await repo.write(record);
 const saved=await repo.read(id);assert.equal(saved.turns.length,80);assert.equal(saved.archiveIds.length,3);
 const reopened=createAssistantSessionStore(directory,{protect});assert.equal((await reopened.readTurn(id,entryId(rows[0]))).message,'用户0');
 const ref=entryId(rows[0])+':sources';assert.equal((await reopened.readEvidence(id,{ref,position:2})).items[0].key,'b');
 assert.equal((await reopened.history(id,{offset:0,limit:4})).turns.length,4);
 const other={id:randomUUID(),state:{},turns:[],updated:1};await repo.write(other);await assert.rejects(repo.readEvidence(other.id,{ref,position:2}),/不存在/);
 await assert.rejects(repo.history(id,{limit:999}),/参数/);await assert.rejects(repo.readEvidence(id,{ref:'../model:sources'}));
 const raw=await fs.readFile(path.join(directory,id+'.archive',entryId(rows[0])+'.json'),'utf8');assert.ok(!raw.includes('用户0'));
 await repo.remove(id);await assert.rejects(repo.readEvidence(id,{ref}),/不存在/);await repo.restore(id);assert.equal((await repo.readEvidence(id,{ref,position:2})).items[0].key,'b');
});
test('caller hot-window truncation archives original row; editing never archives removed branch as active',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'context-edit-')),repo=createAssistantSessionStore(directory,{protect}),id=randomUUID();
 const r={id,state:{insightPlan:plan()},updated:1,turns:Array.from({length:80},(_,i)=>row(i))};await repo.write(r);
 let s=await repo.read(id);const first=s.turns[0];s.turns=[...s.turns,row(81)].slice(-80);s.updated=2;await repo.write(s);
 assert.equal((await repo.readTurn(id,entryId(first))).message,first.message);
 s=await repo.read(id);const removed=s.turns[0];const edited=reviseConversation(s,{editTurnId:entryId(removed),expectedSessionUpdated:2});
 assert.deepEqual(edited.state.contextMemory.domains.consultation.plan,plan());edited.turns.push(row(90));edited.updated=3;await repo.write(edited);
 await assert.rejects(repo.readTurn(id,entryId(removed)),/不存在/);assert.equal((await repo.history(id)).total,2);
});
test('revision restores domain conditions, invalidates summary and preserves action receipts',()=>{
 const r={updated:2,state:{insightPlan:plan(),actions:[{id:'sent',status:'completed'}]},turns:[row(1)]};commitContext(r,null);const prev=structuredClone(r);
 r.state.insightPlan=plan('salary',['深圳']);r.turns.push({...row(2),context:{insightPlan:r.state.insightPlan}});commitContext(r,prev);r.state.contextMemory.compaction={bad:true};
 const edited=reviseConversation(r,{editTurnId:entryId(r.turns[1]),expectedSessionUpdated:2});
 assert.deepEqual(edited.state.contextMemory.domains.consultation.plan.queries[0].filters.city,['广州','深圳']);assert.equal(edited.state.contextMemory.compaction,undefined);assert.equal(edited.state.actions[0].status,'completed');
});
test('automatic summaries use referenced sources and never overwrite structural constraints; cache and failure behavior',async()=>{
 const state={contextMemory:contextState({insightPlan:plan()})};
 state.contextMemory.domains.consultation.entries=Array.from({length:4},(_,i)=>({id:'e'+i,user:'项目经历'.repeat(700),assistant:'待处理问题'.repeat(700)}));
 let calls=0;const fetcher=async(url,o)=>{calls++;const rows=JSON.parse(JSON.parse(o.body).messages[1].content);return response({notes:[{sourceIds:[rows[0].id],text:'讨论过项目经历，还有问题待处理。'}]});};
 const result=await compactRoutingContext(routingContext(state,'工资'),{state,env,fetcher,threshold:3000});
 assert.equal(result.diagnostic.status,'created');assert.equal(result.usage[0].prompt_tokens,100);assert.deepEqual(result.view.previous_query_plan,plan());
 const cachedState={contextMemory:result.memory};const cached=await compactRoutingContext(routingContext(cachedState,'工资'),{state:cachedState,env,fetcher,threshold:15000});assert.equal(cached.diagnostic.status,'reused');assert.equal(calls,1);
 const small=await compactRoutingContext(routingContext({},'工资'),{env,fetcher});assert.equal(small.diagnostic.status,'not_needed');assert.equal(calls,1);
 const failure=await compactRoutingContext(routingContext(state,'工资'),{state,env,fetcher:async()=>response({notes:[{sourceIds:['invented'],text:'假摘要'}]}),threshold:3000});assert.equal(failure.diagnostic.status,'fallback');assert.deepEqual(failure.view.previous_query_plan,plan());
});
test('saved-list references use stable positions without reloading index or permitting invented refs',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'context-ref-')),repo=createAssistantSessionStore(directory,{protect}),id=randomUUID();
 const first=row(1);first.turn.result.sources=[{key:'one',title:'第一份'},{key:'two',title:'第二份'}];await repo.write({id,updated:1,state:{},turns:[first]});
 const ref=entryId(first)+':sources',agent=createChatAgent({repository:repo,intentRecognition:true,getModel:async()=>env,fetcher:async()=>response({type:'reference',reference:{ref,position:2}})});
 try{const body=await agent.prepareIntent({message:'第二条给我看看',conversationId:id});const answer=await agent.recall(body);assert.equal(answer.result.sources[0].key,'two');assert.equal(answer.trace[0].tool,'read_saved_result');assert.ok(answer.answer.includes('原列表第2条'));}finally{agent.close();}
 assert.throws(()=>validateRecognizedIntent({type:'reference',reference:{ref:'invented:sources'}},{message:'看看',state:{}}),/unknown_result_reference/);
});
