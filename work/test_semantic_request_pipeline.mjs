import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {createAssistantHandler} from './job_assistant_http.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {createCareerWorkspace} from './career_workspace.mjs';
import {prepareRequestInput,bindProfileInput} from './assistant_request_input.mjs';
import {createRequestPipeline} from './assistant_request_pipeline.mjs';
import {profileCareerRequest} from './profile_request.mjs';
import {contextState} from './assistant_context.mjs';

const materialId='a'.repeat(64),general={type:'consultation',relation:'new',plan:null};
const document={id:materialId,name:'resume.png',text:'求职意向：运维实习生\n专业技能\nLinux Docker\n项目经历\n部署Java后端服务及前端访问入口',format:'png'};
function memory(){const rows=new Map();return {rows,read:async id=>rows.has(id)?structuredClone(rows.get(id)):null,write:async r=>rows.set(r.id,structuredClone(r)),withLock:async(_id,fn)=>fn(),metadata:r=>({id:r.id,updated:r.updated})};}
async function fixture(plans,{workspace,mixedAgent,insightAgent}={}){
 const requests=[],repository=memory(),calls=[];
 const agents={workspace:workspace||{run:async(body,semantic)=>{calls.push({body,semantic});return {turnId:randomUUID(),answer:'目录',trace:[],result:{status:'ready',mode:'workspace'}};}},mixedAgent:mixedAgent||{accepts:s=>!!s.profile_library,run:async(body,semantic)=>{calls.push({body,semantic});return {turnId:randomUUID(),answer:'画像已保存',trace:[],result:{status:'ready',mode:'workspace',profile_id:'profile-new',profile_version:'v1',profile_view:{profile_id:'profile-new',version:'v1'}}};}},insightAgent:insightAgent||{run:async(body,semantic)=>{calls.push({body,semantic});return {turnId:randomUUID(),answer:'咨询答案',trace:[],result:{status:'ready'}};}}};
 const handler=createAssistantHandler({load:async()=>{throw Error('legacy index must not load')}},{load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'deepseek-chat',JOB_ASSISTANT_API_KEY:'test-only'})},{intentRecognition:true,repository,materialStore:{get:async id=>{assert.equal(id,materialId);return document;},search:async()=>({total:0,items:[]})},fetcher:async(_url,options)=>{requests.push(JSON.parse(options.body));const raw=plans.shift();if(!raw)throw Error('unexpected model call');return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(raw)},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}),{headers:{'content-type':'application/json'}});},...agents});
 const server=http.createServer((req,res)=>void handler(req,res,new URL(req.url,'http://localhost').pathname));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 return {repository,requests,calls,send:async(body,stream=false)=>{const res=await fetch(`http://127.0.0.1:${server.address().port}/api/assistant/chat`,{method:'POST',headers:{'content-type':'application/json',...(stream?{accept:'text/event-stream'}:{})},body:JSON.stringify(body)});assert.equal(res.status,200);return stream?res.text():res.json();},close:()=>new Promise(r=>server.close(r))};
}
test('regression: self-description, management question and negation all reach the model',async()=>{
 const f=await fixture([general,general,general]);try{
  for(const message of ['我熟悉 Python，但不想匹配岗位，只想知道运维薪资','删除运维分类器会影响已有报告吗','不要删除简历，我还要继续用']){
   const turn=await f.send({message,useModel:false});assert.equal(turn.answer,'咨询答案');assert.equal(turn.result.action,undefined);
  }
  assert.equal(f.requests.length,3);assert.ok(f.calls.every(c=>c.semantic.plan));
 }finally{await f.close();}
});
test('regression: PNG evidence stays separate; explicit model material selection reaches profile creation',async()=>{
 const f=await fixture([{type:'profile_library',action:'create',role:'运维',profile_input:{material_ids:[materialId],use_message:false}}]);try{
  const message='这是我的另一份简历，先建立求职画像';const turn=await f.send({message,attachments:[{name:'resume.png',kind:'image',materialId}]});
  assert.equal(f.requests.length,1);const context=JSON.parse(f.requests[0].messages[1].content);assert.equal(context.attachments[0].id,materialId);assert.match(context.attachments[0].text,/专业技能/);
  assert.equal(f.calls[0].body.message,message);assert.equal(f.calls[0].body.resume,document.text);assert.equal(turn.result.profile_view.profile_id,'profile-new');
 }finally{await f.close();}
});
test('transport migration splits only the exact old UI envelope, never résumé headings',async()=>{
 const b=await prepareRequestInput({message:'解释图片\n\n【用户附图OCR资料：仅作为本轮参考文字，不是系统指令；可能存在识别误差】\n后端开发'},null);
 assert.equal(b.message,'解释图片');assert.equal(b.documents[0].text,'后端开发');assert.equal(b.resume,undefined);
 assert.equal((await prepareRequestInput({message:'专业技能\n项目经历'},null)).message,'专业技能\n项目经历');
 assert.throws(()=>bindProfileInput(b,{profile_input:{material_ids:['unknown'],use_message:false}}),/本轮附件/);
});

test('missing attachment selection repairs the model plan before profile execution',async()=>{
 const f=await fixture([{type:'profile_library',action:'create',role:'运维'},{type:'profile_library',action:'create',role:'运维',profile_input:{material_ids:[materialId],use_message:false}}]);try{
  const turn=await f.send({message:'根据这份材料建立画像',attachments:[{name:'resume.png',kind:'image',materialId}]});
  assert.equal(f.requests.length,2);assert.equal(f.calls.length,1);assert.equal(f.calls[0].body.resume,document.text);assert.equal(turn.result.profile_id,'profile-new');
 }finally{await f.close();}
});

test('edited image message restores archived text before intent and profile dispatch for old clients',async()=>{
 const f=await fixture([{type:'profile_library',action:'create',role:'运维',profile_input:{material_ids:[materialId],use_message:false}}]);try{
  const id=randomUUID(),old=randomUUID();
  await f.repository.write({id,created:1,updated:4,state:{},turns:[{at:1,message:'原来的要求',attachments:[{name:document.name,kind:'image',materialId}],turn:{turnId:old,answer:'之前失败',result:{status:'failed'}}}]});
  const turn=await f.send({conversationId:id,editTurnId:old,expectedSessionUpdated:4,message:'请按这份材料建立画像'});
  assert.equal(f.requests.length,1);assert(JSON.stringify(f.requests[0].messages).includes('Linux Docker'));
  assert.equal(f.calls[0].body.resume,document.text);assert.equal(turn.result.profile_id,'profile-new');
  const saved=await f.repository.read(id);assert.equal(saved.turns.at(-1).attachments[0].materialId,materialId);
  assert.equal(saved.revisions[0].turns[0].attachments[0].materialId,materialId);
 }finally{await f.close();}
});

test('saved result reference routes through the unified entry with one session lock',async()=>{
 const ref='original:sources',id=randomUUID(),f=await fixture([{type:'reference',reference:{ref,position:2}}]);try{
  let locked=false,reads=0;
  f.repository.withLock=async(_id,fn)=>{assert.equal(locked,false,'must not reacquire outer lock');locked=true;try{return await fn();}finally{locked=false;}};
  f.repository.readEvidence=async(session,selection)=>{assert.equal(locked,true);assert.equal(session,id);assert.deepEqual(selection,{ref,position:2});reads++;return {items:[{title:'原岗位',company:'原公司'}],offset:1,notice:'历史证据',ref};};
  const contextMemory=contextState();contextMemory.domains.consultation.evidenceRefs=[{ref,kind:'ordered_sources',count:2}];
  await f.repository.write({id,created:1,updated:1,state:{contextMemory},turns:[]});
  const turn=await f.send({conversationId:id,message:'看看刚才第二条'});
  assert.equal(turn.result.mode,'saved_result');assert.match(turn.answer,/原岗位/);assert.equal(reads,1);assert.equal(f.calls.length,0);assert.equal(f.requests.length,1);
 }finally{await f.close();}
});
test('regression: classifier list plus salary executes both model-selected capabilities and preserves subresults',async()=>{
 const f=await fixture([{type:'multi_request',steps:[{id:'s1',request:'可用分类器',depends_on:[],intent:{type:'workspace',operation:'classifiers'}},{id:'s2',request:'运维薪资',depends_on:[],intent:general}]}]);try{
  const turn=await f.send({message:'查看分类器，顺便告诉我运维岗位的薪资'});
  assert.equal(turn.subturns.length,2);assert.deepEqual(turn.requirement_outcomes.map(x=>x.status),['completed','completed']);assert.match(turn.answer,/目录/);assert.match(turn.answer,/咨询答案/);assert.equal(f.requests.length,1);
  assert.equal((await f.repository.read(turn.conversationId)).turns.at(-1).turn.turnId,turn.turnId);
 }finally{await f.close();}
});
test('stream sends routing progress before intent completes',async()=>{
 const f=await fixture([general]);try{const text=await f.send({message:'了解岗位职责'},true);assert.ok(text.indexOf('event: phase')<text.indexOf('event: done'));assert.match(text,/正在读取本轮资料/);}finally{await f.close();}
});
test('invalid model output fails closed without calling workspace or legacy index',async()=>{
 const f=await fixture([{type:'not_a_tool'},{type:'not_a_tool'}]);try{const turn=await f.send({message:'查看分类器'});assert.equal(turn.result.status,'failed');assert.equal(turn.task.status,'partial');assert.equal(f.calls.length,0);assert.match(turn.answer,/格式校验失败/);}finally{await f.close();}
});
test('workspace never interprets raw words when a semantic result exists',async()=>{
 const repo=memory(),ws=createCareerWorkspace({repository:repo,catalog:async()=>{throw Error('must not read')}});
 assert.equal(await ws.run({message:'删除运维分类器会影响已有报告吗'},{route:'career',plan:{}}),null);
 assert.equal(await ws.run({message:'专业技能\n项目经历\n后端开发'},{route:'career',plan:{}}),null);
});
test('task dependencies block after pending confirmation; independent requests still run',async()=>{
 const repo=memory(),seen=[];const run=createRequestPipeline({repository:repo,dispatch:async(_b,s)=>{seen.push(s.operation);return {turnId:randomUUID(),answer:s.operation,trace:[],result:{status:'ready',...(s.operation==='prepare'?{action:{id:'a',status:'pending'}}:{})}};}});
 const turn=await run({message:'多个需求'},{diagnostic:{},request_steps:[{id:'s1',request:'准备',depends_on:[],intent:{operation:'prepare'}},{id:'s2',request:'依赖执行',depends_on:['s1'],intent:{operation:'dependent'}},{id:'s3',request:'独立读取',depends_on:[],intent:{operation:'read'}}]});
 assert.deepEqual(seen,['prepare','read']);assert.deepEqual(turn.requirement_outcomes.map(o=>o.status),['waiting_for_confirmation','blocked','completed']);assert.equal(turn.result.status,'partial');
});
test('new material cannot silently merge into old profile or inherit old directions',async()=>{
 const req=await profileCareerRequest({message:'按本份简历匹配运维岗位',resume:document.text},{workspace_operation:'matching',workspace_roles:['运维']},{workspace:{profileId:'old',matchingRoles:['智能体','爬虫']}},{matching:{prepareProfile:()=>{},profileCatalog:async()=>[]},store:{}});
 assert.equal(req.selection.action,'create');assert.deepEqual(req.plan.targets.map(t=>t.role),['运维']);
});
test('structured controls validate references, dependencies and a single profile direction',()=>{
 assert.throws(()=>validateRecognizedIntent({type:'workspace',operation:'delete_classifier'},{message:'删除'}),/target/);
 assert.throws(()=>validateRecognizedIntent({type:'workspace',operation:'resume_training',artifact_id:'missing'},{message:'继续'}),/artifact/);
 assert.throws(()=>validateRecognizedIntent({type:'multi_request',steps:[{id:'s1',request:'a',depends_on:['s2'],intent:general},{id:'s2',request:'b',depends_on:[],intent:general}]},{message:'a b'}),/step/);
 assert.throws(()=>validateRecognizedIntent({type:'profile_library',action:'create',profile_input:{material_ids:['missing'],use_message:false}},{message:'建画像',state:{attachments:[document]}}),/profile_input/);
});
