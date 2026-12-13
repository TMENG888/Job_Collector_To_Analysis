import test from 'node:test';
import assert from 'node:assert/strict';
import {recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {validateIntentRepair} from './assistant_intent_format.mjs';
import {assistantUsage} from './model_usage.mjs';
import {contextState} from './assistant_context.mjs';

const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture-only'};
const plan={type:'consultation',relation:'new',plan:{version:2,role:'爬虫/数据采集',followup:false,queries:[{id:'q1',role:'爬虫/数据采集',question:'数据库知识面试题',metric:'interviews',interview:{mode:'role_topic',roles:['爬虫/数据采集'],topic:'数据库知识',quantity:{kind:'default',count:null}}}],background:[]}};
const good=JSON.stringify(plan),broken=good.replace('}],"background"','},"background"');
const response=(content,{usage={prompt_tokens:100,completion_tokens:50},finish='stop'}={})=>Response.json({choices:[{message:{content},finish_reason:finish}],usage});

test('missing array delimiter receives one metered repair with identical context and lexical values',async()=>{
 const bodies=[];
 const r=await recognizeAssistantIntent({message:'有没有对应的面试题可以练手的呢',state:{history:[{role:'user',text:'爬虫需要哪些数据库知识'}]},env,fetcher:async(_url,init)=>{
  const body=JSON.parse(init.body);bodies.push(body);assert.deepEqual(body.response_format,{type:'json_object'});
  return response(bodies.length===1?broken:good);
 }});
 assert.equal(bodies.length,2);assert.equal(r.diagnostic.status,'recognized');assert.equal(r.plan.queries[0].interview.topic,'数据库知识');
 const before=JSON.parse(bodies[0].messages[1].content),after=JSON.parse(bodies[1].messages[1].content);
 const {plan_validation_feedback,...rest}=after;assert.deepEqual(rest,before);assert.equal(plan_validation_feedback.rejected_text,broken);
 assert.equal(plan_validation_feedback.syntax,true);assert.equal(r.diagnostic.plan_repair.error,'intent_invalid_json');
 const usage=assistantUsage({requests:[...r.diagnostic.additional_requests,r.diagnostic]});
 assert.equal(usage.requests,2);assert.equal(usage.input,200);assert.equal(usage.output,100);assert.equal(usage.unknown,0);
 assert.equal(usage.estimate,.0016);
});

for(const [name,change] of [
 ['role',p=>{p.plan.queries[0].role='软件实施';}],
 ['topic',p=>{p.plan.queries[0].interview.topic='网络';}],
 ['quantity',p=>{p.plan.queries[0].interview.quantity={kind:'explicit',count:20};}],
 ['side effect',p=>{p.type='training';p.operation='prepare';p.role='爬虫';}],
 ['filter',p=>{p.plan.queries[0].filters={city:['北京']};}]
])test(`syntax repair cannot change ${name}`,async()=>{
 let calls=0;const changed=structuredClone(plan);change(changed);
 const r=await recognizeAssistantIntent({message:'相关面试题',env,fetcher:async()=>response(++calls===1?broken:JSON.stringify(changed))});
 assert.equal(calls,2);assert.equal(r.route,'clarify');assert.equal(r.diagnostic.error_code,'intent_invalid_plan');assert.match(r.question,/格式校验失败/);assert.doesNotMatch(r.question,/补充.*岗位/);
});

test('contract repair preserves type, operations, scope and task identity, but allows missing material selection',()=>{
 const before={type:'profile_library',action:'create',role:'运维'};
 assert.doesNotThrow(()=>validateIntentRepair(before,{...before,profile_input:{material_ids:['real'],use_message:false}}));
 for(const patch of [{type:'training'},{action:'delete'},{role:'全部岗位'}])assert.throws(()=>validateIntentRepair(before,{...before,...patch}),/changed_scope/);
 assert.throws(()=>validateIntentRepair(before,{...before,filters:{city:['北京']}}),/changed_scope/);
 assert.throws(()=>validateIntentRepair(before,{...before,interview:{topic:'新增主题'}}),/changed_scope/);
 assert.doesNotThrow(()=>validateIntentRepair(before,{...before,filters:{}}));
 assert.throws(()=>validateIntentRepair({type:'consultation',task_link:{action:'new',task_id:'real'}},{type:'consultation',task_link:{action:'new',task_id:'invented'}}),/changed_scope/);
});

test('a second invalid output stops after two requests',async()=>{
 let calls=0;
 const r=await recognizeAssistantIntent({message:'相关面试题',env,fetcher:async()=>{calls++;return response(broken);}});
 assert.equal(calls,2);assert.equal(r.diagnostic.error_code,'intent_invalid_json');assert.equal(r.diagnostic.additional_requests.length,1);
});

test('repaired syntax still passes reference ownership and task validation',async()=>{
 let calls=0;const text=JSON.stringify({type:'reference',reference:{ref:'not-owned',position:1}});
 const r=await recognizeAssistantIntent({message:'查看原帖',env,fetcher:async()=>response(++calls===1?text.slice(0,-1):text)});
 assert.equal(calls,2);assert.equal(r.route,'clarify');assert.equal(r.diagnostic.error_code,'intent_invalid_plan');
});

for(const [name,fetcher,code] of [
 ['unknown usage',()=>response(broken,{usage:null}),'intent_invalid_json'],
 ['truncation',()=>response(broken,{finish:'length'}),'intent_response_incomplete'],
 ['unknown finish',()=>response(good,{finish:null}),'intent_response_incomplete'],
 ['network reset',()=>{throw Error('ECONNRESET secret');},'intent_network_error'],
 ['authentication',()=>new Response('secret',{status:401}),'intent_http_401'],
 ['unsupported JSON mode',()=>new Response('secret',{status:400}),'intent_http_400'],
 ['rate limit',()=>new Response('secret',{status:429}),'intent_http_429'],
 ['broken stream',()=>new Response('data: {invalid}\n\n',{headers:{'content-type':'text/event-stream'}}),'intent_network_error']
])test(`${name} never triggers a paid automatic retry`,async()=>{
 let calls=0;
 const r=await recognizeAssistantIntent({message:'面试练习',env,fetcher:(...args)=>{calls++;return fetcher(...args);}});
 assert.equal(calls,1);assert.equal(r.diagnostic.error_code,code);assert.doesNotMatch(JSON.stringify(r),/secret|fixture-only/);
});

test('repair timeout consumes remaining total budget and preserves original usage',async t=>{
 let now=0,calls=0;const timeouts=[],timeout=AbortSignal.timeout.bind(AbortSignal);
 t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);return timeout(ms);});
 const keepAlive=setTimeout(()=>{},1000);
 try{
  const r=await recognizeAssistantIntent({message:'面试练习',env,timeoutMs:50,now:()=>now,fetcher:async()=>{calls++;if(calls===1){now=40;return response(broken);}return new Promise(()=>{});}});
  assert.equal(calls,2);assert.deepEqual(timeouts,[50,10]);assert.equal(r.diagnostic.error_code,'intent_timeout');
  const usage=assistantUsage({requests:[...r.diagnostic.additional_requests,r.diagnostic]});assert.equal(usage.requests,2);assert.equal(usage.unknown,1);assert.equal(usage.input,100);
 }finally{clearTimeout(keepAlive);}
});

test('repair reuses one history summary and counts summary only once',async()=>{
 const memory=contextState();
 memory.domains.consultation.entries=[{id:'old',user:'历史资料'.repeat(7000),assistant:'历史回复'},{id:'latest',user:'新问题',assistant:'新回复'}];
 let summaries=0,intents=0;
 const r=await recognizeAssistantIntent({message:'相关面试题',state:{contextMemory:memory},env,fetcher:async(_url,init)=>{
  const body=JSON.parse(init.body);
  if(body.thinking?.type==='disabled'){summaries++;return response(JSON.stringify({notes:[{sourceIds:['old'],text:'历史参考'}]}));}
  intents++;return response(intents===1?broken:good);
 }});
 assert.equal(summaries,1);assert.equal(intents,2);assert.equal(r.diagnostic.status,'recognized');
 assert.equal(r.diagnostic.additional_requests.filter(x=>x.phase==='context_summary').length,1);
 assert.equal(assistantUsage({requests:[...r.diagnostic.additional_requests,r.diagnostic]}).requests,3);
});
