import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createConsultationPreparation} from './consultation-preparation.mjs';
import {createInsightQueryAgent} from './fixture-consultation-selector.mjs';
import {createRecruiterModel} from './job-recruiter-model.mjs';
import {preparationBudget,checkPreparationBudget} from './preparation-budget.mjs';
import {preparationCardHtml} from '../job_collector_ui/public/consultation-preparation.js';
import {createCollectionControl} from './job_assistant_collection.mjs';
import {createInsightTrainingQueue} from './insight-training-queue.mjs';

const root='E:/Codex/work/20261127-e06-preparation-flow/tests';await fs.mkdir(root,{recursive:true});
const role='浏览器自动化智能体',message='让 AI 操作浏览器这个方向现在有人招吗？公司一般让这类人做什么，工资大概多少？';
const plan={version:2,role,followup:false,background:[],queries:['count','tasks','salary'].map((metric,i)=>({id:'q'+(i+1),role,metric,group:'none',filters:{},question:message}))};
const graph=async(p,h)=>{await h.validate_plan(p);const ready=await h.check_readiness(p);if(ready.check_related)await h.check_related_tasks();const r=ready.status==='ready'?await h.compose_answer({evidence:await h.query_metrics(p)}):await h.prepare_gap();return h.validate_evidence(r);};
async function fixture({sufficient=false,readiness='classifier_missing',semanticReady=true,empty=false}={}){
  const directory=await fs.mkdtemp(path.join(root,'flow-')),id=randomUUID(),taskId=randomUUID(),records=new Map();
  const calls=[],state={sufficient,readiness,semanticReady,empty,collectionStatus:'running',trainingStatus:'queued',semanticStatus:'extracting',waiting:false};
  const repository={read:async id=>structuredClone(records.get(id)||null),write:async r=>records.set(r.id,structuredClone(r)),withLock:async(_id,fn)=>fn(),metadata:r=>({id:r.id,updated:r.updated})};
  await repository.write({id,state:{history:[],actions:[],insightPending:{taskId,plan,originalPlan:plan,tasks:plan.queries,message,completed:[],backgroundBlocks:[]},consultationTask:{id:taskId}},turns:[],updated:1});
  const store={readiness:async()=>({status:state.readiness,publication:{id:'p',role}}),refresh:async()=>{calls.push('publish');},query:async p=>p.queries.map(q=>({...q,statistics:{count:state.empty?0:12,salary_count:12,mean:18,median:18,p25:12,p75:24,converted_count:0,tagged_count:state.semanticReady?12:0},items:q.metric==='tasks'&&state.semanticReady?[{name:'开发浏览器任务执行流程',count:8}]:[],provenance:{revision:'fixture-publication',prepared_at:'2026-11-27T00:00:00Z'}}))};
  const collection={prepare:async(args,s)=>{calls.push('prepare');const p={id:randomUUID(),status:'pending',action:args.action,config:{label:role,keywords:[role],cities:args.cities||['广州','深圳'],platforms:args.platforms||['zhaopin'],pace:'safe'}};s.actions.push(p);return {action:p};},execute:async()=>{calls.push('collect');return {status:'submitted',task:{id:'c1'}};},read:async(_name,args)=>({task:{id:args.task_id,status:state.collectionStatus,waiting_human:state.waiting,stored_rows:222}})};
  const training={list:async()=>({busy:false,jobs:[{id:'t1',status:state.trainingStatus,message:'训练状态'}]}),enqueue:async()=>{calls.push('enqueue');return {id:'t1',status:'queued'};},start:async(_id,options)=>{calls.push(['train',options]);state.trainingStatus='training';return {id:'t1'};},cancel:async()=>{calls.push('cancelTraining');}};
  const semantic={status:async()=>({busy:false,run:{id:'s1',status:state.semanticStatus,processed:100,sampleCount:200}}),start:async options=>{calls.push(['extract',options]);return {run:{id:'s1'}};},cancel:async()=>{calls.push('cancelSemantic');}};
  const options={directory,repository,store,collection,training,semantic,pool:async()=>({sufficient:state.sufficient,usable:1000,candidates:state.sufficient?200:0})};
  let manager=createConsultationPreparation(options);
  const propose=()=>manager.propose({conversationId:id,taskId,role,queries:plan.queries,readiness:{status:state.readiness}});
  const decide=(card,decision='confirm',changes)=>manager.decide({conversationId:id,actionId:card.id,revision:card.revision,decision,changes});
  const current=async()=> (await manager.status(id)).preparations[0];
  return {id,taskId,directory,calls,state,repository,store,collection,training,semantic,options,propose,decide,current,get manager(){return manager;},restart(){manager=createConsultationPreparation(options);return manager;}};
}

test('resumed linked training updates paused consultation without starting another job',async()=>{
  const f=await fixture({sufficient:true});await f.decide(await f.propose());await f.manager.tick();
  f.state.trainingStatus='failed';await f.manager.tick();assert.equal((await f.current()).status,'paused');
  f.restart();f.state.trainingStatus='labeling';await f.manager.tick();assert.equal((await f.current()).status,'training');
  f.state.trainingStatus='completed';f.state.readiness='ready';await f.manager.tick();assert.equal((await f.current()).status,'ready');
  assert.equal(f.calls.filter(c=>c==='enqueue').length,1);
  assert.equal(f.calls.filter(c=>Array.isArray(c)&&c[0]==='train').length,1);
});

test('uncertain and budget pauses do not auto-resume from a training status',async()=>{
  for(const guard of [{uncertain:true},{pauseReason:'budget'}]){
    const f=await fixture({sufficient:true});await f.decide(await f.propose());await f.manager.tick();
    f.state.trainingStatus='failed';await f.manager.tick();const card=await f.current(),file=path.join(f.directory,card.id+'.json');
    const w=JSON.parse(await fs.readFile(file,'utf8'));await fs.writeFile(file,JSON.stringify({...w,...guard}));
    f.state.trainingStatus='completed';f.state.readiness='ready';await f.manager.tick();assert.equal((await f.current()).status,'paused');
  }
});

test('E06 early preparation card precedes composition; no paid or crawler request before confirmation',async()=>{
  const f=await fixture();const events=[];
  const agent=createInsightQueryAgent({repository:f.repository,store:f.store,preparation:f.manager,workspace:{},collection:f.collection,graph,getModel:async()=>{throw Error('no empty-data composition');}});
  const first=await agent.run({conversationId:f.id,message},{route:'career',plan},{emit:e=>events.push(e)});
  assert.equal(events[0].type,'preparation_card');assert.equal(first.result.action.operation,'consultation_preparation');assert.equal(first.result.coverage.length,3);
  assert(first.result.coverage.every(q=>q.status==='blocked'));assert.equal(first.result.action.role,role);assert(!f.calls.includes('collect'));
  const record=await f.repository.read(f.id);assert.equal(record.state.insightPending.plan.queries.length,3);assert.equal(record.state.consultationTask.sourceQuestion,message);
});

test('confirmation -> collection -> training -> publication -> all three original answers once',async()=>{
  const f=await fixture(),agent=createInsightQueryAgent({repository:f.repository,store:f.store,preparation:f.manager,workspace:{},collection:f.collection,graph});
  const card=await f.propose();await f.decide(card);await f.manager.tick();assert.equal((await f.current()).status,'collecting');
  f.state.collectionStatus='completed';f.state.sufficient=true;await f.manager.tick();assert.equal((await f.current()).status,'awaiting_training');
  assert(!f.calls.includes('enqueue'));await f.decide(await f.current(),'confirm_training');await f.manager.tick();assert.equal((await f.current()).status,'training');
  assert((await f.current()).trainingArtifactId);assert.equal((await f.repository.read(f.id)).state.workspace.artifacts[0].jobId,'t1');
  f.state.trainingStatus='completed';f.state.readiness='preparing';await f.manager.tick();assert.equal((await f.current()).status,'publishing');
  f.state.readiness='ready';await f.manager.tick();assert.equal((await f.current()).status,'completed');
  const r=await f.repository.read(f.id);assert.equal(r.turns.length,1);assert(r.turns[0].automatic);assert.equal(r.turns[0].message,'');assert.equal(r.turns[0].turn.result.evidence.length,3);assert.deepEqual(r.turns[0].turn.result.evidence.map(e=>e.metric),['count','tasks','salary']);
  assert(r.turns[0].turn.result.evidence.every(e=>e.role===role));assert.equal(r.state.insightPending,undefined);
  assert.equal(f.calls.filter(c=>c==='collect').length,1);assert.equal(f.calls.filter(c=>Array.isArray(c)&&c[0]==='train').length,1);
  assert.deepEqual(f.calls.find(c=>Array.isArray(c)&&c[0]==='train')[1].labelBudget,preparationBudget(null));
  assert.deepEqual(f.calls.find(c=>Array.isArray(c)&&c[0]==='train')[1].schemaBudget,preparationBudget(null));
  await Promise.all([f.manager.tick(),f.manager.tick()]);assert.equal((await f.repository.read(f.id)).turns.length,1);
  const reread=await agent.continuation(f.id);assert.equal(reread.ready,false);assert.equal(reread.automaticTurns.length,1);
});

test('existing raw rows skip collection, reusable publication skips training',async()=>{
  const f=await fixture({sufficient:true});const card=await f.propose();assert.equal(card.config,null);await f.decide(card);await f.manager.tick();assert(!f.calls.includes('collect'));assert.equal((await f.current()).status,'training');
  const g=await fixture({readiness:'preparing'});g.manager.setDelivery(async()=>({turnId:'answer'}));await g.decide(await g.propose());g.state.readiness='ready';await g.manager.tick();assert.equal((await g.current()).status,'completed');assert(!g.calls.includes('enqueue'));
});

test('missing duty evidence triggers bounded extraction before automatic answer',async()=>{
  const f=await fixture({readiness:'ready',semanticReady:false});f.manager.setDelivery(async()=>({turnId:'answer'}));await f.decide(await f.propose());await f.manager.tick();assert.equal((await f.current()).status,'extracting');
  assert.deepEqual(f.calls.find(c=>Array.isArray(c)&&c[0]==='extract')[1].budget,preparationBudget(null));
  f.state.semanticStatus='completed';f.state.semanticReady=true;await f.manager.tick();assert.equal((await f.current()).status,'completed');
});

test('duplicate confirmations and ticks do not duplicate crawler submission',async()=>{
  const f=await fixture(),card=await f.propose();await Promise.all([f.decide(card),f.decide(card)]);await Promise.all([f.manager.tick(),f.manager.tick()]);await f.manager.tick();assert.equal(f.calls.filter(c=>c==='collect').length,1);
});

for(const condition of ['login','partial','failed','paused'])test('collection '+condition+' stops later paid steps',async()=>{
  const f=await fixture(),card=await f.propose();await f.decide(card);await f.manager.tick();if(condition==='login')f.state.waiting=true;else f.state.collectionStatus=condition;
  await f.manager.tick();assert.equal((await f.current()).status,'paused');assert(!f.calls.includes('enqueue'));await f.manager.tick();assert.equal(f.calls.filter(c=>c==='collect').length,1);
});

test('manual recovery rechecks same collection ID and resumes within authorization',async()=>{
  const f=await fixture();await f.decide(await f.propose());await f.manager.tick();f.state.waiting=true;await f.manager.tick();f.state.waiting=false;f.state.collectionStatus='completed';f.state.sufficient=true;await f.decide(await f.current(),'recheck');await f.manager.tick();assert.equal((await f.current()).status,'awaiting_training');assert(!f.calls.includes('enqueue'));await f.decide(await f.current(),'confirm_training');await f.manager.tick();assert.equal((await f.current()).status,'training');assert.equal(f.calls.filter(c=>c==='collect').length,1);
});

for(const status of ['needs_samples','rejected','failed','interrupted'])test('training '+status+' does not publish or restart',async()=>{
  const f=await fixture({sufficient:true});await f.decide(await f.propose());await f.manager.tick();f.state.trainingStatus=status;await f.manager.tick();assert.equal((await f.current()).status,'paused');assert(!f.calls.includes('publish'));await f.manager.tick();assert.equal(f.calls.filter(c=>Array.isArray(c)&&c[0]==='train').length,1);
});

test('restart reads existing collection and later advances without resubmission',async()=>{
  const f=await fixture();await f.decide(await f.propose());await f.manager.tick();f.restart();f.state.collectionStatus='completed';f.state.sufficient=true;await f.manager.tick();assert.equal((await f.current()).status,'awaiting_training');f.restart();await f.manager.tick();assert(!f.calls.includes('enqueue'));await f.decide(await f.current(),'confirm_training');await f.manager.tick();assert.equal((await f.current()).status,'training');assert.equal(f.calls.filter(c=>c==='collect').length,1);
});

test('uncertain dispatch after crash is paused rather than replayed',async()=>{
  const f=await fixture();const card=await f.propose();await f.decide(card);const file=path.join(f.directory,card.id+'.json'),w=JSON.parse(await fs.readFile(file,'utf8'));w.status='dispatching';await fs.writeFile(file,JSON.stringify(w));f.restart();await f.manager.tick();assert.equal((await f.current()).status,'paused');assert(!f.calls.includes('collect'));await assert.rejects(f.decide(await f.current(),'recheck'),/结果不确定/);
});

test('cancel prevents later steps; stale revision and wrong conversation rejected',async()=>{
  const f=await fixture(),card=await f.propose();await assert.rejects(f.manager.decide({conversationId:randomUUID(),actionId:card.id,decision:'confirm',revision:card.revision}),/不属于/);
  const edit=await f.decide(card,'edit',{maxCost:3,cities:['广州'],platforms:['zhaopin']});assert.equal(edit.maxCost,3);await assert.rejects(f.decide(card),/更新/);await f.decide(edit,'cancel');await f.manager.tick();assert(!f.calls.includes('collect'));
});

test('confirmed scope is immutable and saved authorization is verified',async()=>{
  const f=await fixture(),card=await f.propose();await f.decide(card);await assert.rejects(f.decide(await f.current(),'edit',{maxCost:20}),/只能调整/);
  const file=path.join(f.directory,card.id+'.json'),w=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(w.authorization.maxCost,null);w.maxCost=20;await fs.writeFile(file,JSON.stringify(w));await f.manager.tick();assert.equal((await f.current()).status,'paused');assert(!f.calls.includes('collect'));
});

test('new consultation supersedes old preparation and cannot deliver its answer',async()=>{
  const f=await fixture();await f.decide(await f.propose());const r=await f.repository.read(f.id);r.state.insightPending.taskId=randomUUID();await f.repository.write(r);await f.manager.tick();assert.equal((await f.current()).status,'superseded');assert(!f.calls.includes('collect'));
});

test('available publication resumes while incremental collection is running',async()=>{
  const f=await fixture();f.manager.setDelivery(async()=>({turnId:'answer'}));await f.decide(await f.propose());await f.manager.tick();f.state.readiness='ready';await f.manager.tick();assert.equal((await f.current()).status,'completed');assert(!f.calls.includes('enqueue'));
});

test('budget guard blocks actual model transport before spending',async()=>{
  assert.throws(()=>checkPreparationBudget(preparationBudget(1),.8,.3),/上限/);assert.throws(()=>preparationBudget(-1),/费用/);
  let calls=0;const directory=await fs.mkdtemp(path.join(root,'budget-'));
  const model=createRecruiterModel({dataDir:directory,runtimeDir:directory,credentials:{load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'test-only'})},fetcher:async()=>{calls++;throw Error('transport must not run');}});
  await assert.rejects(model.request('x'.repeat(1000),{role},{budget:preparationBudget(.001)}),/费用上限/);assert.equal(calls,0);
});

test('unlimited fee survives editing and restart, and reaches every preparation stage without a cap',async()=>{
  const f=await fixture({sufficient:true}),initial=await f.propose();assert.equal(initial.maxCost,null);
  const capped=await f.decide(initial,'edit',{maxCost:10});assert.equal(capped.maxCost,10);
  const cleared=await f.decide(capped,'edit',{maxCost:null});assert.equal(cleared.maxCost,null);
  await f.decide(cleared);f.restart();await f.manager.tick();
  const options=f.calls.find(c=>Array.isArray(c)&&c[0]==='train')[1];
  for(const budget of [options.schemaBudget,options.labelBudget])assert.doesNotThrow(()=>checkPreparationBudget(budget,5000,20000));
  f.state.trainingStatus='completed';f.state.readiness='ready';f.state.semanticReady=false;await f.manager.tick();
  const extraction=f.calls.find(c=>Array.isArray(c)&&c[0]==='extract')[1].budget;
  assert.equal(extraction.enforce,false);assert.equal(extraction.limit,null);
  let delivered=0;f.manager.setDelivery(async(_w,{budget})=>{assert.equal(budget.enforce,false);assert.equal(budget.limit,null);checkPreparationBudget(budget,5000,20000);delivered++;return {turnId:'unlimited-answer'};});
  f.state.semanticStatus='completed';f.state.semanticReady=true;await f.manager.tick();
  assert.equal((await f.current()).status,'completed');assert.equal(delivered,1);
});

test('unlimited model calls retain their usage ledger even above the former limit',async()=>{
  const directory=await fs.mkdtemp(path.join(root,'unlimited-')),budget=preparationBudget(null);budget.spent=5000;
  const model=createRecruiterModel({dataDir:directory,runtimeDir:directory,credentials:{load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'test-only'}),status:async()=>({configured:true,provider_id:'deepseek'})},fetcher:async()=>Response.json({usage:{prompt_tokens:1000,completion_tokens:100},choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]})});
  assert.equal((await model.request('Return JSON',{test:true},{budget})).ok,true);
  const ledger=(await model.status()).usage;assert.equal(ledger.requests,1);assert.equal(ledger.input,1000);assert.equal(ledger.output,100);assert.equal(ledger.estimate,.0048);assert(Math.abs(budget.spent-5000.0048)<1e-8);
});

test('card exposes concrete scope and consent without a budget input',async()=>{
  const f=await fixture(),html=preparationCardHtml(await f.propose());assert.match(html,/浏览器自动化智能体/);assert.match(html,/广州、深圳/);assert.match(html,/智联招聘/);assert.match(html,/DeepSeek \/ Qwen/);assert.doesNotMatch(html,/name="maxCost"/);assert.doesNotMatch(html,/¥null|¥10|规范 10%/);assert.match(html,/aria-live="polite"/);assert.match(html,/调整采集范围/);assert.match(html,/确认采集<\/button>/);assert.match(html,/采集确认不包含分类器训练/);
});

test('real collection proposal expands supported cities and preserves narrowed edit without any HTTP side effect',async()=>{
  const f=await fixture();let calls=0;
  const collection=createCollectionControl({baseUrl:'http://127.0.0.1:8789',storageDir:f.directory,getCities:()=>['广州','深圳'],fetcher:async()=>{calls++;throw Error('must not request');}});
  const manager=createConsultationPreparation({...f.options,collection});
  const a=await manager.propose({conversationId:f.id,taskId:f.taskId,role,queries:plan.queries,readiness:{status:'classifier_missing'}});
  assert.deepEqual(a.config.cities,['广州','深圳']);assert(a.config.platforms.includes('zhaopin'));
  const b=await manager.decide({conversationId:f.id,actionId:a.id,revision:a.revision,decision:'edit',changes:{cities:['深圳'],platforms:['zhaopin'],maxCost:5}});
  assert.deepEqual(b.config.cities,['深圳']);assert.deepEqual(b.config.platforms,['zhaopin']);assert.equal(calls,0);
});

test('real training queue preserves existing budgets for classification-only labeling',async()=>{
  const directory=await fs.mkdtemp(path.join(root,'queue-')),calls=[];
  const service={credentials:{status:async()=>({configured:true})},status:async()=>({busy:false,credentials:{configured:true}}),schemas:{status:async()=>({model:{configured:true}}),draft:async args=>{calls.push(['schema',args]);return {id:'d',usage:{estimate:.01}};},approve:async()=>({id:'s'})},previewSampling:async()=>({canStart:true}),start:async args=>{calls.push(['label',args]);return {id:'run'};},run:async()=>({status:'completed',eligible:true})};
  const queue=createInsightTrainingQueue({directory,service,pollMs:1});const job=await queue.enqueue({taskId:'all',inputFile:'kb://all',role,keywords:role,rows:1000});
  await queue.start(job.id,{confirmed:true,schemaBudget:preparationBudget(1),labelBudget:preparationBudget(6)});
  for(let i=0;i<100&&(await queue.list()).busy;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal((await queue.list()).jobs[0].status,'completed');assert.equal(calls[0][1].budget.limit,1);assert.equal(calls[1][1].budget.limit,6);assert.equal(calls[1][1].jointAnnotations,false);
});

test('delivery interrupted after saved answer is recovered without replay',async()=>{
  const f=await fixture({readiness:'ready'}),a=await f.propose();await f.decide(a);
  const file=path.join(f.directory,a.id+'.json'),w=JSON.parse(await fs.readFile(file,'utf8'));w.status='delivering';w.eventId=f.taskId+':prepared';await fs.writeFile(file,JSON.stringify(w));
  const r=await f.repository.read(f.id);delete r.state.insightPending;r.turns.push({automatic:true,turn:{turnId:'existing',preparation_event_id:w.eventId}});await f.repository.write(r);
  f.restart().setDelivery(()=>{throw Error('must not replay');});await f.manager.tick();assert.equal((await f.current()).status,'completed');
});

test('automatic answer is generated using original question and verified scoped evidence',async()=>{
  const f=await fixture({readiness:'ready'});let context;
  createInsightQueryAgent({repository:f.repository,store:f.store,preparation:f.manager,workspace:{},collection:f.collection,graph,getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'test-only'}),fetcher:async(_url,options)=>{
    const request=JSON.parse(options.body);context=JSON.parse(request.messages[1].content);
    return Response.json({usage:{prompt_tokens:500,completion_tokens:80},choices:[{finish_reason:'stop',message:{content:JSON.stringify({blocks:[{type:'text',refs:['q1','q2','q3'],text:'当前快照有 {{q1.count}} 条招聘样本，职责包括开发浏览器任务执行流程。月薪中位数为 {{q3.median}}K，样本范围有限。'}]})}}]});
  }});
  await f.decide(await f.propose());await f.manager.tick();const r=await f.repository.read(f.id);assert.equal(context.message,message);assert.equal(context.query_results.length,3);assert.match(r.turns[0].turn.answer,/12 条/);assert.match(r.turns[0].turn.answer,/18K/);
});

test('asking another question retains authorized background task and preserves current query state on delivery',async()=>{
  const f=await fixture();createInsightQueryAgent({repository:f.repository,store:f.store,preparation:f.manager,workspace:{},collection:f.collection,graph});
  const r=await f.repository.read(f.id);r.state.preparationConsultations={[f.taskId]:{pending:structuredClone(r.state.insightPending),task:structuredClone(r.state.consultationTask)}};r.state.insightPending={taskId:'another-task',plan:{...plan,role:'数据分析'},message:'另一问'};r.state.insightPlan={role:'数据分析'};r.state.consultationTask={id:'another-task',role:'数据分析'};await f.repository.write(r);
  await f.decide(await f.propose());f.state.readiness='ready';await f.manager.tick();const after=await f.repository.read(f.id);
  assert.equal((await f.current()).status,'completed');assert.equal(after.state.insightPending.taskId,'another-task');assert.equal(after.state.consultationTask.id,'another-task');assert.equal(after.turns[0].turn.background_completion,true);assert.equal(after.turns[0].turn.result.evidence[0].role,role);
});

test('cancellation interrupts in-flight auto answer and cannot be overwritten by stale delivery state',async()=>{
  const f=await fixture({readiness:'ready'}),card=await f.propose();await f.decide(card);
  let started;const begin=new Promise(r=>started=r);
  f.manager.setDelivery(async(_w,{signal})=>{started();await new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));});
  const tick=f.manager.tick();await begin;await f.decide(card,'cancel');await tick;assert.equal((await f.current()).status,'cancelled');assert.equal((await f.repository.read(f.id)).turns.length,0);
});

test('an unconfirmed sibling preparation prevents whole-question automatic delivery',async()=>{
  const f=await fixture({readiness:'ready'});let deliveries=0;f.manager.setDelivery(async()=>{deliveries++;return {turnId:'answer'};});
  const first=await f.propose();await f.manager.propose({conversationId:f.id,taskId:f.taskId,role:'另一个方向',queries:plan.queries.map(q=>({...q,role:'另一个方向'})),readiness:{status:'preparing'}});
  await f.decide(first);await f.manager.tick();assert.equal(deliveries,0);
});

test('foreground conversation lease contention defers automatic answer without abandoning or duplicating it',async()=>{
  const f=await fixture({readiness:'ready'});let calls=0;f.manager.setDelivery(async()=>{if(++calls===1)throw Error('该会话正在处理，请等待回答完成后再操作');return {turnId:'answered'};});
  await f.decide(await f.propose());await f.manager.tick();assert.equal((await f.current()).status,'ready');await f.manager.tick();assert.equal((await f.current()).status,'completed');assert.equal(calls,2);
});

test('publication with empty evidence does not falsely mark original needs answered',async()=>{
  const f=await fixture({readiness:'ready',empty:true});createInsightQueryAgent({repository:f.repository,store:f.store,preparation:f.manager,workspace:{},collection:f.collection,graph});
  await f.decide(await f.propose());await f.manager.tick();const r=await f.repository.read(f.id);assert.equal(r.turns[0].turn.result.status,'partial');assert(r.turns[0].turn.result.coverage.every(q=>q.status==='partial'));assert.equal(r.state.insightPending.plan.queries.length,3);assert.match((await f.current()).message,/证据不足/);
});

test('query exclusions survive durable preparation and are bound to confirmed scope',async()=>{
  const f=await fixture(),queries=plan.queries.map(q=>({...q,exclude_filters:{employment_type:['实习'],experience:['3-5年']}}));
  const card=await f.manager.propose({conversationId:f.id,taskId:f.taskId,role,queries,readiness:{status:'classifier_missing'}});await f.decide(card);
  const stored=JSON.parse(await fs.readFile(path.join(f.directory,card.id+'.json'),'utf8'));assert.deepEqual(stored.queries[0].exclude_filters,queries[0].exclude_filters);assert.deepEqual(stored.authorization.queryScope[0].exclude_filters,queries[0].exclude_filters);
});

test('separate manager instances cannot submit the same collection concurrently',async()=>{
  const f=await fixture(),card=await f.propose();await f.decide(card);const other=createConsultationPreparation(f.options);
  await Promise.allSettled([f.manager.tick(),other.tick()]);await f.manager.tick();assert.equal(f.calls.filter(c=>c==='collect').length,1);
});

test('pre-request budget rejection is known-unsent rather than uncertain submission',async()=>{
  const f=await fixture({sufficient:true});f.training.start=async()=>{checkPreparationBudget(preparationBudget(.01),0,1);};await f.decide(await f.propose());await f.manager.tick();
  const card=await f.current(),stored=JSON.parse(await fs.readFile(path.join(f.directory,card.id+'.json'),'utf8'));assert.equal(card.status,'paused');assert.equal(stored.uncertain,false);assert.equal(stored.pauseReason,'budget');assert.match(card.message,/新准备卡调整上限/);
});

test('collection pause is monitored after restart and recovers without another user turn',async()=>{
  const f=await fixture();await f.decide(await f.propose());await f.manager.tick();f.state.collectionStatus='paused';await f.manager.tick();assert.equal((await f.current()).status,'paused');
  f.restart();f.state.collectionStatus='running';await f.manager.tick();assert.equal((await f.current()).status,'collecting');assert.doesNotMatch((await f.current()).message,/paused/);assert.equal(f.calls.filter(c=>c==='collect').length,1);
});

test('enough saved samples on partial collection offer a training card without starting paid work',async()=>{
  const f=await fixture();await f.decide(await f.propose());await f.manager.tick();f.state.collectionStatus='partial';f.state.sufficient=true;await f.manager.tick();
  const a=await f.current();assert.equal(a.status,'awaiting_training');assert.equal(a.pool.candidates,200);assert.match(a.message,/疑似数据 200 条，已达标/);assert.doesNotMatch(a.message,/门槛|固定样本|至少|流程/);assert(!f.calls.includes('enqueue'));
  const html=preparationCardHtml(a);assert.match(html,/训练「浏览器自动化智能体」分类器/);assert.match(html,/data-preparation-action="confirm_training" >确认训练/);
  await f.manager.tick();f.restart();await f.manager.tick();assert(!f.calls.includes('enqueue'));
  await Promise.all([f.decide(a,'confirm_training'),f.decide(a,'confirm_training')]);await f.manager.tick();await f.manager.tick();assert.equal(f.calls.filter(c=>Array.isArray(c)&&c[0]==='train').length,1);
});

test('training confirmation rejects stale cards and rechecks sample availability before enqueue',async()=>{
  const f=await fixture();await f.decide(await f.propose());await f.manager.tick();f.state.collectionStatus='completed';f.state.sufficient=true;await f.manager.tick();const a=await f.current();
  await assert.rejects(f.decide({...a,revision:a.revision-1},'confirm_training'),/更新/);
  f.state.sufficient=false;await f.decide(a,'confirm_training');await f.manager.tick();assert.equal((await f.current()).status,'paused');assert(!f.calls.includes('enqueue'));assert.equal(f.calls.filter(c=>c==='collect').length,1);
});

test('older paused preparation retains original authorization and receives explicit training confirmation',async()=>{
  const f=await fixture();const a=await f.propose();await f.decide(a);await f.manager.tick();const file=path.join(f.directory,a.id+'.json'),saved=JSON.parse(await fs.readFile(file,'utf8'));
  saved.status='paused';saved.message='采集paused；保留断点，请在关联任务中续爬后检查进度';delete saved.pauseReason;delete saved.confirmationStage;await fs.writeFile(file,JSON.stringify(saved));
  f.restart();f.state.collectionStatus='paused';f.state.sufficient=true;await f.manager.tick();const current=await f.current();assert.equal(current.status,'awaiting_training');assert.equal(current.collectionTaskId,'c1');assert(!f.calls.includes('enqueue'));
  const next=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(next.authorizationHash,saved.authorizationHash);assert.deepEqual(next.queries,saved.queries);
});

test('cancelled preparation cannot be trained by an old confirmation',async()=>{
  const f=await fixture();await f.decide(await f.propose());await f.manager.tick();f.state.collectionStatus='completed';f.state.sufficient=true;await f.manager.tick();const a=await f.current();await f.decide(a,'cancel');
  await assert.rejects(f.decide(a,'confirm_training'),/更新/);await f.manager.tick();assert(!f.calls.includes('enqueue'));
});

test('available classifier avoids pool precheck and a published answer supersedes pending training',async()=>{
  const f=await fixture({readiness:'preparing'});f.options.pool=async()=>{throw Error('must not check training pool for an available classifier');};f.restart();await f.propose();
  const g=await fixture();await g.decide(await g.propose());await g.manager.tick();g.state.collectionStatus='completed';g.state.sufficient=true;await g.manager.tick();assert.equal((await g.current()).status,'awaiting_training');
  g.manager.setDelivery(async()=>({turnId:'published'}));g.state.readiness='ready';await g.manager.tick();await g.manager.tick();assert.equal((await g.current()).status,'completed');assert(!g.calls.includes('enqueue'));
});
