import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createConsultationPreparation} from './consultation-preparation.mjs';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {consultationRoleOptions} from './consultation-role-options.mjs';
import {selectConsultationRoles,validateRoleSelections,roleSelectionContext} from './consultation-role-selector.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {pendingScopeChoices,applyConfirmedScope,scopeQueryIdentity} from './consultation-scope-choice.mjs';
import {createTargetTrainingReadiness} from './target-training-readiness.mjs';
import {preparationCardHtml} from '../job_collector_ui/public/consultation-preparation.js';
import http from 'node:http';
import {createAssistantHandler} from './job_assistant_http.mjs';

const root='E:/Codex/work/20261210-classifier-scope/tests';await fs.mkdir(root,{recursive:true});
const target='运维',candidate='运维实习生';
const options=consultationRoleOptions({roles:[{role:candidate,status:'ready',classification_scope:{definition:'在指导下参与日常运行维护的实习岗位',include:['巡检及部署支持'],exclude:['主导运维体系架构设计']}}]});
const plan={version:2,role:target,followup:false,queries:[{id:'q1',role:target,metric:'skills',group:'none',filters:{city:['北京']},exclude_filters:{platform:['前程无忧']},question:'运维需要哪些技能？'}],background:[]};
const selection={target_id:'t1',target,status:'needs_confirmation',role_id:options[0].role_id,role:candidate,reason:'现有分类器仅覆盖实习支持岗位，不能代表通用运维全量。'};
const pool={role:target,status:'ready',sufficient:true,canPrepare:true,usable:1200,candidates:200,requiresSemanticRecall:false,annotationReadiness:{ready:true},reusedFrom:{role:candidate}};

test('HTTP scope replies reach the consultation agent before workspace or index routing, JSON and SSE',async()=>{
  const f=await fixture(),a=await f.propose(),record=await f.repository.read(f.id);record.state.actions=[a];await f.repository.write(record);
  let calls=0;
  const handler=createAssistantHandler({load:async()=>{throw Error('scope reply must not load legacy index');}},{load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'deepseek-chat',JOB_ASSISTANT_API_KEY:'test-only'})},{repository:f.repository,intentRecognition:true,fetcher:async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({type:'consultation_scope',action_id:a.id,revision:a.revision,decision:'accept_scope'})},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}),{headers:{'content-type':'application/json'}}),workspace:{run:async()=>{throw Error('scope reply must not go to workspace');}},insightAgent:{run:async(_body,semantic)=>{assert.equal(semantic.scope_choice?.actionId,a.id);calls++;return {answer:'已按确认范围续答',result:{status:'ready'}};}}});
  const server=http.createServer((req,res)=>void handler(req,res,new URL(req.url,'http://localhost').pathname));await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{for(const stream of [false,true]){const response=await fetch(`http://127.0.0.1:${server.address().port}/api/assistant/chat`,{method:'POST',headers:{'content-type':'application/json',...(stream?{accept:'text/event-stream'}:{})},body:JSON.stringify({conversationId:f.id,message:'可以，先按这个范围看'})});assert.equal(response.status,200);const body=await response.text();assert.match(body,/已按确认范围续答/);if(stream)assert.match(body,/event: done/);}assert.equal(calls,2);}finally{await new Promise(r=>server.close(r));}
});
async function fixture({reusable=false}={}){
  const directory=await fs.mkdtemp(path.join(root,'scope-')),id=randomUUID(),taskId=randomUUID(),records=new Map(),calls=[];
  const repository={read:async id=>structuredClone(records.get(id)),write:async r=>records.set(r.id,structuredClone(r)),withLock:async(_id,fn)=>fn(),metadata:r=>({id:r.id,updated:r.updated})};
  const initial={id,state:{history:[],actions:[],insightPending:{taskId,plan,originalPlan:plan,tasks:plan.queries,message:'查询运维技能',completed:[],backgroundBlocks:[]}},turns:[],updated:1};await repository.write(initial);
  const store={roleOptions:async()=>options,readiness:async({role})=>({status:role===candidate?'ready':'classifier_missing',publication:{id:'p',role,version:'v',rules_hash:'r',revision:'1'}}),refresh:async()=>calls.push('refresh'),query:async p=>{calls.push(['query',p]);return p.queries.map(q=>({...q,statistics:{count:25,tagged_count:25},items:[{name:'Linux',count:20}],provenance:{revision:'1'}}));}};
  const sourceProbe=async()=>{calls.push('sources');return {role:target,status:'sources_possible',requiresSemanticRecall:true,needsCollection:false,message:'请确认评估疑似数据量。'};};
  const manager=createConsultationPreparation({directory,repository,store,sourceProbe,candidateProbe:async()=>{calls.push('paid_evaluation');return pool;},reuseProbe:async()=>{calls.push('reuse');return reusable?pool:null;},pool:async()=>pool,training:{list:async()=>({busy:false,jobs:[]}),enqueue:async()=>{calls.push('train');throw Error('must not train');}},collection:{},semantic:{}});
  const propose=()=>manager.propose({conversationId:id,taskId,role:target,queries:plan.queries,readiness:{status:'scope_confirmation',selection}});
  const decide=(card,decision)=>manager.decide({conversationId:id,actionId:card.id,revision:card.revision,decision});
  return {directory,id,taskId,repository,store,manager,propose,decide,calls};
}
test('related classifier stays unbound until user consents; actual scope metadata is provided',()=>{
  const c=roleSelectionContext(plan,options);assert.equal(c.classifiers[0].classification_scope.definition,options[0].classification_scope.definition);
  const result=validateRoleSelections({selections:[{target_id:'t1',status:'needs_confirmation',role_id:options[0].role_id,reason:selection.reason}]},c);
  assert.equal(result[0].role,candidate);assert.throws(()=>validateRoleSelections({selections:[{target_id:'t1',status:'needs_confirmation',role_id:'invented',reason:'x'}]},c),/ID/);
});
test('scope proposal and status reads create no source probe, evaluation or training',async()=>{
  const f=await fixture(),a=await f.propose();assert.equal(a.confirmationStage,'scope');await f.manager.status(f.id);await f.manager.tick();assert.deepEqual(f.calls,[]);
  for(const d of ['confirm','confirm_training','edit'])await assert.rejects(f.decide(a,d),/先选择/);
  const html=preparationCardHtml(a);assert.match(html,/data-preparation-action="accept_scope"/);assert.match(html,/保留「运维」/);assert(!html.includes('费用不限'));
});
test('accept is durable, scoped to task and queries, keeps exclusions and never trains',async()=>{
  const f=await fixture(),a=await f.propose();let r=await f.repository.read(f.id);r.state.actions=[a];await f.repository.write(r);
  const accepted=await f.decide(a,'accept_scope');assert.equal(accepted.scopeDecision,'accept_scope');
  assert.equal((await f.decide(a,'accept_scope')).id,a.id);
  r=await f.repository.read(f.id);assert.deepEqual(pendingScopeChoices(r.state),[]);
  const selected=applyConfirmedScope([selection],{state:r.state,taskId:f.taskId,plan,options});assert.equal(selected[0].status,'matched');
  assert.equal(applyConfirmedScope([selection],{state:r.state,taskId:'another',plan,options})[0].status,'needs_confirmation');
  assert.equal(applyConfirmedScope([selection],{state:r.state,taskId:f.taskId,plan:{...plan,queries:[{...plan.queries[0],filters:{city:['上海']}}]},options})[0].status,'needs_confirmation');
  assert.equal(applyConfirmedScope([selection],{state:r.state,taskId:f.taskId,plan,options:[]})[0].status,'uncertain');
  await f.manager.tick();assert(!f.calls.includes('paid_evaluation'));assert(!f.calls.includes('train'));
});
test('stale revision, changed query and removed classifier cannot accept old choice',async()=>{
  for(const kind of ['revision','query','removed']){
    const f=await fixture(),a=await f.propose();
    if(kind==='revision')a.revision--;
    if(kind==='query'){const r=await f.repository.read(f.id);r.state.insightPending.plan.queries[0].filters={city:['杭州']};await f.repository.write(r);}
    if(kind==='removed')f.store.roleOptions=async()=>[];
    await assert.rejects(f.decide(a,'accept_scope'));
  }
});
test('reject with valid reused pool exposes training confirmation but never starts training',async()=>{
  const f=await fixture({reusable:true}),a=await f.propose(),b=await f.decide(a,'prepare_target');
  assert.equal(b.status,'awaiting_training');assert.equal(b.pool.candidates,200);assert.equal(b.pool.reusedFrom.role,candidate);await f.manager.tick();assert.deepEqual(f.calls,['reuse']);
});
test('reject without reusable evidence requires candidate assessment confirmation',async()=>{
  const f=await fixture(),b=await f.decide(await f.propose(),'prepare_target');assert.equal(b.confirmationStage,'candidates');assert.equal(b.status,'pending');
  await f.manager.tick();assert.deepEqual(f.calls,['reuse','sources']);
  const r=await f.repository.read(f.id),readyOptions=consultationRoleOptions({roles:[{role:target,status:'ready'}]});
  assert.equal(applyConfirmedScope([selection],{state:r.state,taskId:f.taskId,plan,options:readyOptions})[0].role,target);
});
test('natural-language scope decision validates actual action identity and never authorizes training',async()=>{
  const f=await fixture(),a=await f.propose(),state={actions:[a]};
  const intent=validateRecognizedIntent({type:'consultation_scope',action_id:a.id,revision:a.revision,decision:'accept_scope'},{message:'可以，先按这个范围看',state});
  assert.equal(intent.scope_choice.decision,'accept_scope');assert(!intent.workspace_operation);
  for(const raw of [{action_id:'other',revision:a.revision,decision:'accept_scope'},{action_id:a.id,revision:0,decision:'prepare_target'},{action_id:a.id,revision:a.revision,decision:'confirm_training'}])assert.throws(()=>validateRecognizedIntent({type:'consultation_scope',...raw},{state}));
});
test('full agent confirms via chat, queries actual classifier and preserves requested role and filters',async()=>{
  const f=await fixture(),agent=createTaskQueryAgent({repository:f.repository,store:f.store,preparation:f.manager,workspace:{},collection:{},selectRoles:async()=>[selection]});
  const first=await agent.run({conversationId:f.id,message:'运维技能'},{route:'career',plan});assert.equal(first.result.action.confirmationStage,'scope');assert.deepEqual(f.calls,[]);
  const a=first.result.action,turn=await agent.run({conversationId:f.id,message:'可以，就用这个范围'},{route:'career',scope_choice:{actionId:a.id,revision:a.revision,decision:'accept_scope'}});
  assert.equal(turn.result.evidence[0].role,candidate);assert.equal(turn.result.evidence[0].requested_role,target);assert.deepEqual(turn.result.evidence[0].filters,{city:['北京']});assert.deepEqual(turn.result.evidence[0].exclude_filters,{platform:['前程无忧']});assert.match(turn.answer,/不代表原目标/);assert(!f.calls.includes('train'));
});
test('confirmed scope auto-answers available direction while another direction remains pending',async()=>{
  const f=await fixture(),a=await f.propose(),r=await f.repository.read(f.id);r.state.insightPending.plan.queries.push({id:'q2',role:'前端',metric:'skills',group:'none',filters:{},question:'前端技能'});await f.repository.write(r);
  await f.manager.propose({conversationId:f.id,taskId:f.taskId,role:'前端',queries:[r.state.insightPending.plan.queries[1]],readiness:{status:'classifier_missing'}});
  await f.decide(a,'accept_scope');let deliveries=0;f.manager.setDelivery(async()=>{deliveries++;return {turnId:'partial',result:{status:'partial'}};});await f.manager.tick();await f.manager.tick();assert.equal(deliveries,1);
  const cards=(await f.manager.status(f.id)).preparations;assert.equal(cards.find(c=>c.role===target).status,'completed');assert.equal(cards.find(c=>c.role==='前端').status,'pending');
});
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
async function reuseFixture(){
  const directory=await fs.mkdtemp(path.join(root,'reuse-')),versions={schema:'source-schema',scope:'source-v',index:1,extractor:'textcnn-v',embedding:'embedding-v',policy:'policy-v'};
  const prior={...pool,role:candidate,threshold:.36,checkedAt:'2026-12-09T00:00:00Z',versions};const dir=path.join(directory,hash(candidate));await fs.mkdir(dir);await fs.writeFile(path.join(dir,'latest.json'),JSON.stringify(prior));
  const docs={source:{sha256:versions.schema,schema:{retrieval:{skill_keywords:['Linux'],duty_keywords:['巡检']}}},target:{sha256:'target-schema',schema:{retrieval:{skill_keywords:['Linux'],duty_keywords:['巡检']}}}};
  const preview={paidRequests:0,canStart:true,scopeRevision:versions.scope,scopeCandidates:1200,sampling:{targetCandidates:200},annotationSchema:{sha256:versions.schema},semanticRecall:{ready:true,threshold:.36,indexRevision:1,uieIdentity:versions.extractor,embeddingIdentity:versions.embedding,policyIdentity:versions.policy}};
  let calls=0;const service={schemas:{status:async(_input,role)=>({approved:role===candidate?docs.source:docs.target})},previewSampling:async(_i,_r,_n,o)=>{calls++;assert(!o.allowCompute);return preview;}};
  const m=createTargetTrainingReadiness({directory,service,history:async()=>[],modelFactory:()=>{throw Error('no paid call');}});
  return {m,docs,preview,calls:()=>calls};
}
test('reuse requires identical retrieval query and current scope/extractor/embedding/policy/schema versions',async()=>{
  const f=await reuseFixture(),r=await f.m.reuseCandidates(target,candidate);assert.equal(r.candidates,200);assert.equal(r.role,target);assert.equal(r.reusedFrom.role,candidate);assert.equal(r.versions.schema,'target-schema');assert.equal(f.calls(),1);
  for(const field of ['scopeRevision','annotationSchema','semanticRecall']){const g=await reuseFixture();if(field==='scopeRevision')g.preview[field]='changed';else if(field==='annotationSchema')g.preview[field].sha256='changed';else g.preview[field].embeddingIdentity='changed';assert.equal((await g.m.reuseCandidates(target,candidate)).candidates,null);}
});
test('different queries, missing target schema or unreadable evidence do not relabel old counts',async()=>{
  const f=await reuseFixture();f.docs.target.schema.retrieval.duty_keywords=['主导生产架构'];assert.equal((await f.m.reuseCandidates(target,candidate)).candidates,null);assert.equal(f.calls(),0);
  const g=await reuseFixture();g.docs.target=null;assert.equal((await g.m.reuseCandidates(target,candidate)).candidates,null);
});
test('related selector output requires no speculative re-evaluation of a confirmed exact classifier',async()=>{
  let calls=0;const r=await selectConsultationRoles({plan,options,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'test'},fetcher:async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({selections:[{target_id:'t1',status:'needs_confirmation',role_id:options[0].role_id,reason:selection.reason}]})}}],usage:{prompt_tokens:1,completion_tokens:1}});}});assert.equal(calls,1);assert.equal(r[0].status,'needs_confirmation');
});
