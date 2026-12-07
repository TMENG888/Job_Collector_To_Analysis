import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import {createCareerWorkspace} from './career_workspace.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';
import {collectionOnlyIndex} from './job_assistant_collection.mjs';
import {validateRecognizedIntent,intentPrompt} from './job_assistant_intent_api.mjs';
import {routingContext} from './assistant_context.mjs';
const root='E:/Codex/temp/20261125-training-intent';await fs.mkdir(root,{recursive:true});
const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'test-fixture'};
const decision=(role,extra={})=>({type:'training',operation:'prepare',role,...extra});
async function fixture(){
 const dir=await fs.mkdtemp(root+'/case-'),repository=createAssistantSessionStore(dir,{protect:async(_m,t)=>t}),jobs=[];let starts=0;
 const options={repository,catalog:async()=>({roles:[{role:'智能体/大模型应用',status:'ready'}]}),rows:async()=>1000,training:{list:async()=>({jobs}),enqueue:async p=>{const job={...p,id:'job-'+jobs.length};jobs.push(job);return job;},start:async id=>{starts++;return {id};}}};
 return {repository,options,service:createCareerWorkspace(options),jobs,starts:()=>starts};
}
test('training role is model structured data, grounded and preserves narrow directions',()=>{
 for(const [message,role] of [['可以训练下算法工程师的分类器吗','算法工程师'],['训练一下推荐算法工程师的分类器','推荐算法工程师'],['训练下位机算法工程师分类器','下位机算法工程师']]){
  assert.equal(validateRecognizedIntent(decision(role),{message}).training_intent.role,role);
 }
 assert.throws(()=>validateRecognizedIntent(decision('下算法工程师的'),{message:'可以训练下算法工程师的分类器吗'}),/invalid_training_role/);
 assert.throws(()=>validateRecognizedIntent(decision('爬虫'),{message:'训练算法工程师分类器',state:{filters:{roles:['爬虫']}}}),/source/);
 assert.throws(()=>validateRecognizedIntent(decision('算法工程师',{action_id:'other-session'}),{message:'训练算法工程师分类器'}),/reference/);
 assert.throws(()=>validateRecognizedIntent(decision('算法工程师'),{message:'引用：训练算法工程师分类器'}),/source/);
});
test('training source accepts acronym casing and formatting but rejects different technical roles',()=>{
 for(const message of ['现在能训练下浏览器rpa智能体开发岗位的分类器吗','训练浏览器ＲＰＡ智能体开发分类器','训练浏览器 RPA 智能体开发分类器']){
  const result=validateRecognizedIntent(decision('浏览器RPA智能体开发'),{message});
  assert.equal(result.training_intent.role,'浏览器RPA智能体开发');
 }
 for(const role of ['浏览器RAG智能体开发','浏览器RPA智能体测试','数据科学家']){
  assert.throws(()=>validateRecognizedIntent(decision(role),{message:'现在能训练下浏览器rpa智能体开发岗位的分类器吗'}),/invalid_training_role_source/);
 }
});

test('no name extraction or old-context fallback when model is absent, ambiguous or failed',async()=>{
 const f=await fixture();
 const turn=await f.service.run({message:'训练算法工程师分类器'});
 assert.equal(turn.result.status,'clarification');assert.ok(!turn.result.action);assert.equal(f.jobs.length,0);
 assert.equal(await f.service.run({message:'训练算法工程师分类器'},{route:'clarify',question:'重试'}),null);
 assert.equal(await f.service.run({message:'如何训练算法工程师分类器'},{route:'career',plan:null}),null);
 const direct=await f.service.prepare({operation:'training'},{workspace:{role:'旧岗位',actions:[],artifacts:[]}},{message:'训练算法工程师分类器'});
 assert.equal(direct.status,'clarification');
});
test('correcting pending card invalidates old card and queue uses the new exact name across restart',async()=>{
 const f=await fixture(),message='训练算法工程师分类器';
 const first=await f.service.run({message},validateRecognizedIntent(decision('算法工程师'),{message}));
 const saved=await f.repository.read(first.conversationId),oldId=first.result.action.id;
 assert.equal(routingContext(saved.state).pending_training[0].id,oldId);
 const correction='名字不对，是推荐算法工程师';
 const sem=validateRecognizedIntent(decision('推荐算法工程师',{operation:'correct',action_id:oldId}),{message:correction,state:saved.state});
 const next=await f.service.run({message:correction,conversationId:first.conversationId},sem);
 assert.equal(next.result.action.role,'推荐算法工程师');assert.equal(f.starts(),0);
 const restarted=createCareerWorkspace(f.options);
 await restarted.decide({conversationId:first.conversationId,actionId:oldId,decision:'confirm'});assert.equal(f.jobs.length,0);
 const confirm={conversationId:first.conversationId,actionId:next.result.action.id,decision:'confirm'};
 await restarted.decide(confirm);await restarted.decide(confirm);
 assert.equal(f.starts(),1);assert.equal(f.jobs[0].role,'推荐算法工程师');assert.equal(f.jobs[0].keywords,'推荐算法工程师');
});
test('legacy pending cards cannot start training without new name validation',async()=>{
 const f=await fixture(),message='训练算法工程师分类器',t=await f.service.run({message},validateRecognizedIntent(decision('算法工程师'),{message}));
 const record=await f.repository.read(t.conversationId);delete record.state.workspace.actions[0].nameContract;await f.repository.write(record);
 await assert.rejects(()=>f.service.decide({conversationId:t.conversationId,actionId:t.result.action.id,decision:'confirm'}),/重新识别/);assert.equal(f.jobs.length,0);
});
test('HTTP training request calls intent once, then persists exact model role without starting',async()=>{
 const f=await fixture();let calls=0;
 const handler=createAssistantHandler({load:async()=>collectionOnlyIndex},{load:async()=>env},{repository:f.repository,workspace:f.service,intentRecognition:true,fetcher:async(_u,o)=>{
  calls++;assert.equal(JSON.parse(o.body).messages[0].content,intentPrompt);
  return Response.json({choices:[{message:{content:JSON.stringify(decision('算法工程师'))},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:10}});
 }});
 const server=http.createServer(async(req,res)=>{try{await handler(req,res,new URL(req.url,'http://localhost').pathname);}catch(e){res.writeHead(500);res.end(e.message);}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const r=await fetch(`http://127.0.0.1:${server.address().port}/api/assistant/chat`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'可以训练下算法工程师的分类器吗'})});
  const t=await r.json();assert.equal(r.status,200);assert.equal(t.result.action.role,'算法工程师');assert.equal(calls,1);assert.equal(f.starts(),0);assert.equal(t.usage.requests,1);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
