import test from 'node:test';
import assert from 'node:assert/strict';
import {createToolCapabilitySession,createNodeServiceGate,handoffName,nodeCapabilities} from './assistant_node_capabilities.mjs';
import {createChatAgent} from './job_assistant_chat.mjs';
import {createAssistantIndex} from './job_decision_assistant.mjs';
import {collectionOnlyIndex} from './job_assistant_collection.mjs';
const tool=name=>({type:'function',function:{name,description:name,parameters:{type:'object',properties:name==='career_workspace'?{operation:{type:'string',enum:['training','matching','profile','analysis']}}:{}}}});
const registry=[...new Set(Object.values(nodeCapabilities).flatMap(n=>n.tools)), 'career_workspace','read_saved_result','read_conversation_history'].map(tool);
const handoff=target=>({target,reason:'目标需求需要其他业务能力',missing_information:[]});
test('node visibility and server whitelist share one policy; workbench operations are scoped',()=>{
 const session=createToolCapabilitySession(registry);
 assert(session.descriptors().some(t=>t.function.name==='salary_benchmark'));
 assert(!session.descriptors().some(t=>t.function.name==='collection_prepare_action'||t.function.name==='career_workspace'));
 assert.throws(()=>session.assert('career_workspace',{operation:'training'}),{code:'TOOL_MODE_MISMATCH'});
 session.handoff(handoff('training'));
 assert(!session.descriptors().some(t=>t.function.name==='salary_benchmark'));
 assert.throws(()=>session.assert('career_workspace',{operation:'matching'}),{code:'TOOL_NODE_OPERATION_DENIED'});
 assert(session.assert('career_workspace',{operation:'training'}));
 assert.deepEqual(session.descriptors().find(t=>t.function.name==='career_workspace').function.parameters.properties.operation.enum,['training']);
 assert.throws(()=>session.assert('career_workspace',{operation:'delete_classifier'}),{code:'TOOL_NODE_OPERATION_DENIED'});
 assert.deepEqual(registry.find(t=>t.function.name==='career_workspace').function.parameters.properties.operation.enum,['training','matching','profile','analysis']);
});

test('collection can hand off to queries and loads real evidence instead of its placeholder',async()=>{
 let calls=0,loads=0;const agent=createChatAgent({getModel:async()=>env,collectionControl:{},loadComparisonIndex:async()=>{loads++;return index;},fetcher:async(_url,options)=>{
  const req=JSON.parse(options.body);calls++;
  if(calls===1){assert(req.tools.some(t=>t.function.name==='collection_tasks'));assert(!req.tools.some(t=>t.function.name==='search_jobs'));return response(handoffName,handoff('market'));}
  if(calls===2)return response('search_jobs',{cities:['北京']});
  assert.equal(JSON.parse(req.messages.at(-1).content).sources.length,6);return answer('现有岗位包括测试开发[J2]。');
 }});
 try{const turn=await agent.run(collectionOnlyIndex,{message:'帮我爬取测试开发岗位'});assert.equal(loads,1);assert.equal(turn.execution,'model');assert.equal(turn.capability_execution.handoffs[0].to,'market');assert(!turn.trace.some(t=>t.status==='failed'));}finally{agent.close();}
});
test('unknown, unavailable, same-node, stale and looping handoffs fail closed',()=>{
 const s=createToolCapabilitySession([tool('search_jobs')],{maxHandoffs:2});
 assert.throws(()=>s.handoff(handoff('training')),{code:'TOOL_HANDOFF_INVALID'});
 assert.throws(()=>s.handoff(handoff('shell')),{code:'TOOL_HANDOFF_INVALID'});
 assert.throws(()=>s.handoff(handoff('market')),{code:'TOOL_HANDOFF_NOOP'});
 const version=s.revision;s.handoff(handoff('answer'));
 assert.throws(()=>s.assert('search_jobs',{},version),{code:'TOOL_CAPABILITY_STALE'});
 s.handoff(handoff('market'));assert.throws(()=>s.handoff(handoff('answer')),{code:'TOOL_HANDOFF_LIMIT'});
});
test('internal node gate blocks writes and preserves async and request isolation',async()=>{
 let queried=0,written=0;const events=[];
 const gate=createNodeServiceGate({orchestrator:[],query:['db.query'],prepare:['db.write'],answer:[]},{handoffs:{answer:['prepare']},onHandoff:e=>events.push(e)});
 const db=gate.service('db',{query(){queried++;},write(){written++;}});
 assert.throws(()=>db.query(),{code:'TOOL_NODE_PERMISSION_DENIED'});
 await Promise.all([
  gate.run('query',async()=>{await Promise.resolve();db.query();assert.throws(()=>db.write(),{code:'TOOL_NODE_PERMISSION_DENIED'});}),
  gate.run('answer',async()=>{await Promise.resolve();assert.throws(()=>db.query(),{code:'TOOL_NODE_PERMISSION_DENIED'});await gate.handoff('prepare','需要准备数据',()=>db.write());assert.throws(()=>db.write(),{code:'TOOL_NODE_PERMISSION_DENIED'});}),
 ]);
 assert.equal(queried,1);assert.equal(written,1);assert.equal(events.length,1);
 assert.throws(()=>gate.run('query',()=>gate.handoff('prepare','绕过',()=>db.write())),{code:'TOOL_NODE_HANDOFF_DENIED'});
 assert.throws(()=>gate.run('unknown',()=>db.write()),{code:'TOOL_NODE_UNKNOWN'});
});
const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'};
const rows=Array.from({length:6},(_,i)=>({row_no:i+2,job_id:String(i),job_name:'测试开发',city:'北京',experience:'经验不限',education:'本科',skills:['Python'],salary_midpoint_k:10+i}));
const index=createAssistantIndex({role:'测试开发',generated_at:'fixture',cohort_observations:rows},rows.map(r=>({job_id:r.job_id,job_name:r.job_name,job_description:'使用Python开发测试工具。'})));
const response=(name,args,id='call')=>Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]});
const answer=text=>Response.json({choices:[{finish_reason:'stop',message:{content:text}}]});
test('tool loop blocks workbench bypass, hands off, then prepares exactly once without starting',async()=>{
 let calls=0,prepares=0;const requests=[];
 const agent=createChatAgent({getModel:async()=>env,workspace:{prepare:async args=>{prepares++;assert.equal(args.operation,'training');return {status:'ready',mode:'workspace',message:'确认方案待处理',action:{id:'a',status:'pending'},sources:[]};}},fetcher:async(_url,options)=>{
  const req=JSON.parse(options.body);requests.push(req);calls++;
  if(calls===1){assert(!req.tools.some(t=>t.function.name==='career_workspace'));return response('career_workspace',{operation:'training',role:'测试开发'});}
  if(calls===2){assert.equal(JSON.parse(req.messages.at(-1).content).failure_code,'TOOL_MODE_MISMATCH');return response(handoffName,handoff('training'));}
  if(calls===3){assert(!req.tools.some(t=>t.function.name==='salary_benchmark'));assert(req.tools.some(t=>t.function.name==='career_workspace'));return response('career_workspace',{operation:'training',role:'测试开发'});}
  return answer('等待确认。');
 }});
 try{const turn=await agent.run(index,{message:'为我准备一个新的分类任务'});assert.equal(prepares,1);assert.equal(turn.result.action.status,'pending');assert.equal(turn.task.status,'waiting_for_confirmation');assert.equal(turn.capability_execution.handoffs.length,1);assert(turn.trace.some(t=>t.phase==='authorization'));assert.deepEqual(JSON.parse(requests[0].messages[1].content).filters,JSON.parse(requests[2].messages[1].content).filters);}finally{agent.close();}
});
test('switching to answer cannot bypass authorization with a cached query',async()=>{
 let calls=0;const agent=createChatAgent({getModel:async()=>env,fetcher:async(_url,options)=>{
  const req=JSON.parse(options.body);calls++;
  if(calls===1)return response('search_jobs',{});
  if(calls===2)return response(handoffName,handoff('answer'));
  if(calls===3)return response('search_jobs',{});
  assert.equal(JSON.parse(req.messages.at(-1).content).failure_code,'TOOL_MODE_MISMATCH');return answer('岗位原文有Python要求[J2]。');
 }});
 try{const turn=await agent.run(index,{message:'找北京岗位'});assert(turn.trace.some(t=>t.tool==='search_jobs'&&t.status==='ready'));assert(turn.trace.some(t=>t.tool==='search_jobs'&&t.phase==='authorization'));}finally{agent.close();}
});
test('a batch containing handoff never executes a sibling operation',async()=>{
 let calls=0,prepares=0;
 const agent=createChatAgent({getModel:async()=>env,workspace:{prepare:async()=>{prepares++;throw Error('must not run');}},fetcher:async()=>{
  if(++calls===1)return Response.json({choices:[{message:{tool_calls:[{id:'h',type:'function',function:{name:handoffName,arguments:JSON.stringify(handoff('training'))}},{id:'w',type:'function',function:{name:'career_workspace',arguments:JSON.stringify({operation:'training'})}}]}}]});
  return answer('请确认具体岗位？');
 }});
 try{const turn=await agent.run(index,{message:'为我准备一个新的分类任务'});assert.equal(prepares,0);assert.equal(turn.capability_execution.handoffs.length,0);}finally{agent.close();}
});

test('handoffs reserve bounded continuation rounds without using up business rounds',async()=>{
 let calls=0;const steps=[
  [handoffName,handoff('readiness')],['data_quality_report',{}],
  [handoffName,handoff('market')],['search_jobs',{}],['market_statistics',{}],['task_status',{}],
 ];
 const agent=createChatAgent({getModel:async()=>env,fetcher:async()=>{
  const step=steps[calls++];return step?response(...step):answer('已核对测试开发岗位[J2]。');
 }});
 try{const turn=await agent.run(index,{message:'看看北京的岗位'});assert.equal(calls,7);assert.equal(turn.execution,'model');assert.equal(turn.task.limits.model_rounds,8);assert.equal(turn.capability_execution.handoffs.length,2);}finally{agent.close();}
});

test('a failed handoff continuation cannot count as completed or run an unrelated fallback',async()=>{
 let calls=0;const agent=createChatAgent({getModel:async()=>env,fetcher:async()=>++calls===1?response(handoffName,handoff('readiness')):new Response('',{status:401})});
 try{const turn=await agent.run(index,{message:'核对数据质量'});assert.equal(turn.task.status,'failed');assert.equal(turn.task.unfinished.reason,'http_401');assert.equal(turn.trace.length,1);assert.match(turn.answer,/原需求尚未完成/);}finally{agent.close();}
});
