import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {test} from 'node:test';
import {intentPrompt,validateRecognizedIntent,recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {createCollectionControl,collectionOnlyIndex} from './job_assistant_collection.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createChatAgent} from './job_assistant_chat.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';
import {parseCollectionIntent,authorizeCollectionAction} from './job_assistant_collection_intent.mjs';

const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture-private-key'};
const decision=(route,action='none',subject='',question='')=>({route,action,subject,question});
const response=content=>Response.json({choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:20}});

test('explicit general consultation does not fall back to classifier-gated legacy routing',()=>{
 const message='解释两个职业的职责边界与概念关系';
 const r=validateRecognizedIntent({type:'consultation',relation:'new',plan:null},{message});
 assert.deepEqual(r.plan.queries,[]);assert.deepEqual(r.plan.background,[message]);
 assert.throws(()=>validateRecognizedIntent({type:'consultation',relation:'followup',plan:null},{message:'那它们呢'}),/invalid_context_relation/);
});

test('invalid background schema receives one metered semantic repair without executing a tool',async()=>{
 let calls=0;
 const plan={version:2,role:'职业咨询',followup:false,queries:[],background:[{role:'职业咨询',question:'解释概念'}]};
 const r=await recognizeAssistantIntent({message:'解释概念',env,fetcher:async()=>response({type:'consultation',relation:'new',plan:++calls===1?plan:{...plan,background:['解释概念']}})});
 assert.equal(calls,2);assert.equal(r.route,'career');assert.deepEqual(r.plan.queries,[]);assert.equal(r.diagnostic.additional_requests.length,1);
});

test('career profile corrections override coarse collection words without executing a task',()=>{
 const result=validateRecognizedIntent({route:'career',action:'none',workspace_operation:'matching',workspace_roles:[]},{message:'我还做过多个平台一起采集的项目，把这段补充进我的经历。'});
 assert.equal(result.route,'career');assert.equal(result.workspace_operation,'matching');
 assert.equal(result.diagnostic.action,'none');
 assert.throws(()=>validateRecognizedIntent({route:'career',action:'none',plan:{queries:[]}},{message:'岗位工资'}),/invalid_query_plan/);
});

test('semantic collection contract retains human text and constrains proposal operations',()=>{
  const raw='Data Engineer please?';
  const fixed=validateRecognizedIntent(decision('collection','create_start','Data Engineer'),{message:raw});
  assert.equal(fixed.route,'collection');assert.equal(fixed.message,raw);
  assert.equal(fixed.collectionIntent.source,'semantic');assert.deepEqual(fixed.collectionIntent.allowed_actions,['create_start']);
  const read=validateRecognizedIntent(decision('collection','read'),{message:raw});assert.deepEqual(read.collectionIntent.allowed_actions,[]);
  const create=validateRecognizedIntent(decision('collection','create','Data Engineer'),{message:raw});assert.deepEqual(create.collectionIntent.allowed_actions,['create']);
  assert.equal(validateRecognizedIntent(decision('career'),{message:raw}).route,'career');
  assert.equal(validateRecognizedIntent(decision('collection','create_start','Other Role'),{message:raw}).route,'clarify');
  assert.equal(validateRecognizedIntent(decision('clarify','none','','choose scope'),{message:raw}).question,'choose scope');
  assert.throws(()=>validateRecognizedIntent({...decision('collection','create_start','Data Engineer'),execute:true},{message:raw}));
});

test('failed intent API stops before tool selection without retry or secret exposure',async()=>{
  let calls=0;
  const invalid=await recognizeAssistantIntent({message:'数据安全岗位爬虫',env,fetcher:async()=>{calls++;return Response.json({choices:[{message:{content:'bad JSON'}}]});}});
  assert.equal(invalid.route,'clarify');assert.equal(calls,1);assert.equal(invalid.diagnostic.error_code,'intent_response_incomplete');
  const denied=await recognizeAssistantIntent({message:'数据安全岗位爬虫',env,fetcher:async()=>new Response('secret provider error',{status:401})});
  assert.equal(denied.route,'clarify');assert.equal(denied.diagnostic.error_code,'intent_http_401');assert.ok(!JSON.stringify(denied).includes('secret provider error'));
  const keepAlive=setTimeout(()=>{},1000);
  const timeout=await recognizeAssistantIntent({message:'数据安全岗位爬虫',env,timeoutMs:10,fetcher:()=>new Promise(()=>{})});clearTimeout(keepAlive);
  assert.equal(timeout.route,'clarify');assert.equal(timeout.diagnostic.error_code,'intent_timeout');
  await assert.rejects(recognizeAssistantIntent({message:'数据安全岗位爬虫',env,signal:AbortSignal.abort(Error('cancelled')),fetcher:()=>{throw Error('must not fetch');}}),/cancelled/);
  const local=await recognizeAssistantIntent({message:'数据安全岗位爬虫'});assert.equal(local.route,'local');
});

test('HTTP performs intent once before loading; shorthand prepares confirmation without reading task list',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'intent-api-'));
  const repository=createAssistantSessionStore(dir,{protect:async(op,value)=>op==='encrypt'?Buffer.from(value).toString('base64'):Buffer.from(value,'base64').toString()});
  let intentCalls=0,plannerCalls=0,taskReads=0,writes=0,loads=0,decisionValue=decision('collection','create_start','数据安全'),lastId;
  const control=createCollectionControl({baseUrl:'http://127.0.0.1:8788',storageDir:dir,fetcher:async(url,options={})=>{if(options.method==='POST')writes++;else taskReads++;return Response.json({tasks:[],activeCount:0});}});
  const fetcher=async(url,options)=>{
    const body=JSON.parse(options.body);
    if(body.messages[0].content===intentPrompt){
      intentCalls++;assert.ok(!JSON.stringify(body).includes(env.JOB_ASSISTANT_API_KEY));
      return response(decisionValue);
    }
    plannerCalls++;
    if(body.messages.some(row=>row.role==='tool'))return Response.json({choices:[{message:{content:'已准备采集方案'},finish_reason:'stop'}]});
    return Response.json({choices:[{message:{content:null,tool_calls:[{id:'prepare',type:'function',function:{name:'collection_prepare_action',arguments:JSON.stringify({action:'create_start',label:'数据安全',keywords:['数据安全']})}}]},finish_reason:'tool_calls'}]});
  };
  const store={load:async()=>{loads++;return collectionOnlyIndex;}};
  const handler=createAssistantHandler(store,{load:async()=>env},{intentRecognition:true,repository,collectionControl:control,fetcher});
  const server=http.createServer(async(req,res)=>{if(!await handler(req,res,new URL(req.url,'http://localhost').pathname)){res.writeHead(404);res.end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const send=async(body,headers={})=>fetch(base+'/api/assistant/chat',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  try{
    const originalMessage='帮我采集在数据安全这个岗位的数据';
    const first=await send({message:originalMessage,intent_recognition:{route:'career'}});
    assert.equal(first.status,200);const turn=await first.json();lastId=turn.conversationId;
    assert.equal(intentCalls,1);assert.equal(loads,0);assert.equal(taskReads,0);assert.equal(writes,0);
    assert.equal(turn.result.action.action,'create_start');assert.equal(turn.result.action.status,'pending');assert.deepEqual(turn.result.action.config.keywords,['数据安全']);
    assert.equal(turn.task.status,'waiting_for_confirmation');assert.equal(turn.intent_recognition.phase,'intent');assert.equal(turn.model_run.requests.filter(row=>row.phase==='intent').length,1);
    const saved=await repository.read(lastId);assert.equal(saved.turns[0].message,originalMessage);assert.equal(saved.state.history[0].text,originalMessage);
    const before=plannerCalls;
    decisionValue=decision('clarify','none','','你是要新建采集还是查询已有任务？');
    const uncertain=await send({message:'数据安全',conversationId:lastId});const clarifyTurn=await uncertain.json();
    assert.equal(clarifyTurn.task.status,'waiting_for_user');assert.equal(plannerCalls,before);assert.equal(loads,0);assert.equal(taskReads,0);assert.equal(writes,0);
    decisionValue=decision('collection','create_start','数据安全');
    const stream=await send({message:'数据安全岗位爬虫'},{accept:'text/event-stream'});const events=await stream.text();
    assert.match(events,/'?phase"?:"intent"/);assert.match(events,/event: done/);assert.equal(intentCalls,3);assert.equal(writes,0);
    const staleBefore=intentCalls;
    const stale=await send({message:'数据安全岗位爬虫',conversationId:lastId,editTurnId:turn.turnId,expectedSessionUpdated:0});assert.equal(stale.status,400);assert.equal(intentCalls,staleBefore);
    assert.ok(!events.includes(env.JOB_ASSISTANT_API_KEY));
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('direct chat uses a single recognition and preserves original intent when only creating',async()=>{
  let calls=0;
  const control={local:async()=>({status:'ready',mode:'collection',message:'只读',tasks:[]}),read:async()=>({status:'ready',mode:'collection',message:'只读',tasks:[]})};
  const agent=createChatAgent({intentRecognition:true,collectionControl:control,getModel:async()=>env,fetcher:async(url,options)=>{
    const body=JSON.parse(options.body);if(body.messages[0].content===intentPrompt){calls++;return response(decision('clarify','none','','请说明任务'));}
    throw Error('no planner');
  }});
  try{const turn=await agent.run(collectionOnlyIndex,{message:'数据安全'});assert.equal(calls,1);assert.equal(turn.task.status,'waiting_for_user');}finally{agent.close();}
});
