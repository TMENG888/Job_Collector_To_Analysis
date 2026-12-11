import assert from 'node:assert/strict';
import {test} from 'node:test';
import {recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {compactRoutingContext} from './assistant_context_compaction.mjs';
import {scrubTrace} from './assistant_observability.mjs';
import {createChatAgent} from './job_assistant_chat.mjs';
const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'};
const content=JSON.stringify({type:'profile',steps:[{operation:'read_profile'}]});
test('intent alone enables high reasoning and separates streamed reasoning from business JSON',async()=>{
 let body;
 const result=await recognizeAssistantIntent({message:'读取个人资料',env,fetcher:async(url,init)=>{
  body=JSON.parse(init.body);
  const frames=[{choices:[{delta:{reasoning_content:'private reasoning, not JSON'}}]},{choices:[{delta:{content},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:50,completion_tokens_details:{reasoning_tokens:30}}}];
  return new Response(frames.map(f=>`data: ${JSON.stringify(f)}\n\n`).join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 }});
 assert.deepEqual(body.thinking,{type:'enabled'});assert.equal(body.reasoning_effort,'high');assert.equal(body.model,'fixture');assert.equal(body.max_tokens,16384);assert.equal(result.diagnostic.max_tokens,16384);
 assert.deepEqual(body.response_format,{type:"json_object"});assert.equal(result.diagnostic.status,'recognized');assert.equal(result.diagnostic.reasoning_tokens,30);
 assert.equal(JSON.stringify(result).includes('private reasoning'),false);
 assert.deepEqual(scrubTrace({reasoning_content:'secret',content}),{content});
});
test('non-DeepSeek intent settings are unchanged',async()=>{
 let body;await recognizeAssistantIntent({message:'读取个人资料',env:{...env,JOB_ASSISTANT_PROVIDER:'qwen'},fetcher:async(url,init)=>{body=JSON.parse(init.body);return Response.json({choices:[{message:{content},finish_reason:'stop'}]});}});
 assert.equal(body.thinking,undefined);assert.equal(body.reasoning_effort,undefined);assert.equal(body.temperature,0);assert.equal(body.max_tokens,4800);
});
test('context summary continues to disable DeepSeek reasoning',async()=>{
 let body;
 await compactRoutingContext({recent_conversation:[{id:'old',domain:'consultation',text:'早期记录'},{id:'new',domain:'consultation',text:'近期记录'}]},{threshold:0,env,fetcher:async(url,init)=>{
  body=JSON.parse(init.body);return Response.json({choices:[{message:{content:JSON.stringify({notes:[{sourceIds:['old'],text:'历史参考'}]})},finish_reason:'stop'}]});
 }});
 assert.deepEqual(body.thinking,{type:'disabled'});assert.equal(body.reasoning_effort,undefined);assert.equal(body.max_tokens,1800);
});
test('reasoning does not bypass rejection of truncated or concatenated JSON',async()=>{
 for(const [text,finish] of [[content+content,'stop'],[content,'length']]){
  const result=await recognizeAssistantIntent({message:'读取个人资料',env,fetcher:async()=>Response.json({choices:[{message:{content:text,reasoning_content:'private'},finish_reason:finish}]})});
  assert.equal(result.route,'clarify');assert.equal(result.diagnostic.error_code,finish==='length'?'intent_response_incomplete':'intent_invalid_json');
 }
});
test('public recognizer and chat use the same 90 second default',async t=>{
 const timeouts=[],original=AbortSignal.timeout.bind(AbortSignal);
 t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);return original(ms);});
 const fetcher=async()=>Response.json({choices:[{message:{content},finish_reason:'stop'}]});
 await recognizeAssistantIntent({message:'读取个人资料',env,fetcher});
 const chat=createChatAgent({getModel:async()=>env,intentRecognition:true,fetcher});
 try{await chat.prepareIntent({message:'读取个人资料'});}finally{chat.close();}
 assert.deepEqual(timeouts,[90000,90000]);
});
test('contract repair uses remaining intent budget instead of another 90 seconds',async t=>{
 const timeouts=[],original=AbortSignal.timeout.bind(AbortSignal);let clock=0,calls=0;
 t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);return original(ms);});
 const result=await recognizeAssistantIntent({message:'解释职业概念',env,now:()=>clock,fetcher:async()=>{
  calls++;clock=20000;
  return Response.json({choices:[{message:{content:JSON.stringify({type:'consultation',relation:'new',plan:{version:2,role:'职业咨询',followup:false,queries:[],background:calls===1?[{}]:['解释概念']}})},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:50}});
 }});
 assert.equal(result.diagnostic.status,'recognized');assert.deepEqual(timeouts,[90000,70000]);
});
