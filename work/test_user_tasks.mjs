import {SALARY_SERIES_VERSION} from './insight-salary-series.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {beginUserTask,finishUserTask,bindMatchingNeeds,queryIdentity,queryOutcome,matchingIdentity,validateTaskLink,rememberTaskEvidence,reusableTaskEvidence,taskRoutingContext,restoreConsultation} from './assistant_user_tasks.mjs';
import {createInsightQueryAgent as createTaskQueryAgent} from './fixture-consultation-selector.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
import {validateCareerPlan} from './career_plan_contract.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {consultationResumeIntent} from './consultation_task_context.mjs';
import {assistantTaskStatus} from '../job_collector_ui/public/assistant-task-status.js';
import {conversationSnapshot,reviseConversation} from './assistant_message_revision.mjs';

const root='E:/Codex/temp/20261203-task-ledger';await fs.mkdir(root,{recursive:true});
const q=(role,metric='salary',city='')=>({id:'q1',role,metric,group:'none',filters:city?{city:[city]}:{},question:role+'的'+metric});
const plan=query=>({version:2,role:query.role,followup:false,queries:[query],background:[]});
const publication=(role,revision='1')=>({id:role+'-g'+revision,role,version:'model-v1',rules_hash:'rules-v1',revision,created:'2026-12-03'});
const evidence=(query,pub)=>({...query,...(query.metric==='salary'?{salary_experience:{version:SALARY_SERIES_VERSION,points:[]}}:{}),statistics:{count:6,salary_count:6,median:20,mean:20,p25:15,p75:25},items:query.metric==='tasks'?[{name:'开发数据采集程序',count:4}]:[],provenance:{generation:pub.id,classifier:pub.version,rules:pub.rules_hash,revision:pub.revision,prepared_at:pub.created}});
const link=(action,t)=>({action,task_id:t.id,base_revision:t.revision,drop_need_ids:[]});
const graph=async(p,h)=>{await h.validate_plan(p);const r=await h.check_readiness(p);if(r.check_related)await h.check_related_tasks(p);const es=r.status==='ready'?await h.query_metrics(p):[];const out=await h.compose_answer({evidence:es});return h.validate_evidence(out);};
async function fixture(){const dir=await fs.mkdtemp(root+'/case-'),repository=createAssistantSessionStore(dir,{protect:async(_op,s)=>s});const ready=new Set(),queries=[];let revision='1';const store={readiness:async p=>({status:ready.has(p.role)?'ready':'preparing',publication:publication(p.role,revision)}),query:async(p,pub)=>{queries.push(p.queries);return p.queries.map(q=>evidence(q,pub));}};const options={repository,store,graph,workspace:{},collection:{}};return {repository,ready,queries,options,agent:createTaskQueryAgent(options),setRevision:r=>{revision=r;}};}

test('A interrupted by B, matching appends to B, A can resume after reload without completing B',async()=>{
 const f=await fixture();
 const A=await f.agent.run({message:'查询智能体开发薪资'},{route:'career',plan:plan(q('智能体开发'))});
 const B=await f.agent.run({conversationId:A.conversationId,message:'爬虫一般做什么'},{route:'career',plan:plan(q('爬虫','tasks'))});
 assert.notEqual(A.user_task.id,B.user_task.id);
 const before=await f.repository.read(A.conversationId);before.state.workspace={matchingId:'p'};await f.repository.write(before);
 const body='爬虫有哪些岗位适合我的能力',cp=validateCareerPlan({type:'career_plan',targets:[{id:'t1',role:'爬虫',filters:{},count:1,market_metrics:[],market_when:'if_needed'}],preferences:{student:'',avoid_full_ownership:'',salary:''}},{message:body});
 const job={key:'j',job_name:'Python开发',description:'熟悉Python，开发数据采集程序。',salary_raw:'10K',salaryUsable:true};
 const mixed=createMixedCareerAgent({repository:f.repository,matching:{currentProfile:async()=>({version:'profile-v1',profile:{skills:[{name:'Python',evidence:'Python'}]}})},store:{matchingCandidates:async()=>({status:'ready',jobs:[job],publication:publication('爬虫')})},workspace:{},modelFactory:()=>({request:async(_p,d)=>d.jobs?{selected:[{key:'j',student:{status:'unknown',quote:''},ownership:{status:'unknown',quote:''},matches:[{skill:'Python',profile_quote:'Python',jd_quote:'熟悉Python'}],gaps:[],reason:'有Python依据'}],limitation:''}:{opening:'可以考虑这份岗位。',advice:'核对具体职责。'},status:async()=>({usage:{}})})});
 const C=await mixed.run({conversationId:A.conversationId,message:body},{career_plan:cp,task_link:link('append',B.user_task)});
 assert.equal(C.user_task.id,B.user_task.id);assert.equal(C.user_task.revision,2);
 assert.equal(C.user_task.needs.find(n=>n.kind==='matching').status,'completed');
 assert.equal(C.user_task.needs.find(n=>n.kind==='query').status,'pending');assert.equal(C.user_task.status,'partial');
 const loaded=await f.repository.read(A.conversationId);assert.equal(Object.keys(loaded.state.userTasks.tasks).length,2);assert.equal(loaded.state.userTasks.tasks[A.user_task.id].status,'pending');
 f.ready.add('智能体开发');const resumed=await createTaskQueryAgent(f.options).run({conversationId:A.conversationId,message:'刚才智能体薪资呢'},consultationResumeIntent('刚才智能体薪资呢',loaded.state,A.user_task.id));
 assert.equal(resumed.user_task.id,A.user_task.id);assert.equal(resumed.user_task.status,'completed');
 assert.equal((await f.repository.read(A.conversationId)).state.userTasks.tasks[B.user_task.id].status,'partial');
});

test('completed tasks stay immutable; identical current publication reuses evidence in a new linked task',async()=>{
 const f=await fixture();f.ready.add('测试开发');const query=q('测试开发');
 const a=await f.agent.run({message:'查看测试开发薪资'},{route:'career',plan:plan(query)});
 const b=await f.agent.run({conversationId:a.conversationId,message:'再核对一下'},{route:'career',plan:plan(query),task_link:{action:'new',task_id:a.user_task.id}});
 assert.equal(f.queries.length,1);assert.notEqual(a.user_task.id,b.user_task.id);assert.equal(b.user_task.related_task_id,a.user_task.id);assert.equal(b.result.evidence[0].reused_from.task_id,a.user_task.id);
 assert.equal((await f.repository.read(a.conversationId)).state.userTasks.tasks[a.user_task.id].revision,1);
 f.setRevision('2');await f.agent.run({conversationId:a.conversationId,message:'核对新版'},{route:'career',plan:plan(query)});assert.equal(f.queries.length,2);
});

test('evidence reuse rejects changed city, metric, role, model, processing and data revisions',()=>{
 const state={},query=q('测试开发','salary','北京'),run=beginUserTask(state,{message:'薪资',queries:[query]}),pub=publication(query.role),e=evidence(query,pub);
 finishUserTask(state,run,[queryOutcome(query,e)],{turnId:'r'});rememberTaskEvidence(state,run,[e],'r');assert(reusableTaskEvidence(state,query,pub));
 for(const change of [{role:'其他岗位'},{metric:'tasks'},{filters:{city:['深圳']}},{exclude_filters:{experience:['3-5年']}}])assert.equal(reusableTaskEvidence(state,{...query,...change},pub),null);
 for(const change of [{id:'other'},{version:'other'},{rules_hash:'other'},{revision:'other'}])assert.equal(reusableTaskEvidence(state,query,{...pub,...change}),null);
 assert.equal(reusableTaskEvidence(state,query,{}),null);
});

test('matching cannot be marked complete by duties evidence and incomplete counts remain pending',()=>{
 const state={},query=q('爬虫','tasks'),target={role:'爬虫',filters:{},count:3};
 const r=beginUserTask(state,{message:'职责',queries:[query]});finishUserTask(state,r,[queryOutcome(query,evidence(query,publication('爬虫')))],{turnId:'q'});
 const next=beginUserTask(state,{message:'推荐岗位',link:{action:'new',task_id:r.id},targets:[target]});const turn={turnId:'m'};
 finishUserTask(state,next,[queryOutcome(query,evidence(query,publication('爬虫')))],turn);assert.equal(turn.user_task.status,'pending');assert.equal(turn.requirement_check.remaining.length,1);assert.match(assistantTaskStatus(turn),/1 项待处理/);
});

test('revise supersedes only named needs; stale version and late results cannot alter task',()=>{
 const state={},r=beginUserTask(state,{message:'两项',queries:[q('测试开发'),q('测试开发','tasks')]});
 const first=r.task.needs[0],next=beginUserTask(state,{message:'改范围',link:{...link('revise',r),drop_need_ids:[first.id]},queries:[q('测试开发','salary','北京')]});
 assert.equal(first.status,'superseded');assert.equal(r.task.needs[1].status,'pending');
 assert.throws(()=>finishUserTask(state,r,[],{}),/stale/);assert.throws(()=>validateTaskLink(link('append',r),state),/revision/);
 assert.equal(next.revision,2);assert.throws(()=>validateTaskLink({action:'append',task_id:'invented',base_revision:1},state),/reference/);
});

test('new tasks never inherit unrelated consultation conditions and status resumes selected historical task',async()=>{
 const f=await fixture();const a=await f.agent.run({message:'测试开发北京薪资'},{route:'career',plan:plan(q('测试开发','salary','北京'))});
 const b=await f.agent.run({conversationId:a.conversationId,message:'数据分析职责'},{route:'career',plan:plan(q('数据分析','tasks'))});
 const state=(await f.repository.read(a.conversationId)).state;
 const v=validateRecognizedIntent({type:'consultation',relation:'followup',plan:plan(q('数据分析','count')),task_link:{action:'new'}},{message:'数据分析数量',state});assert.deepEqual(v.plan.queries[0].filters,{});
 const r=validateRecognizedIntent({type:'consultation_status',task_link:link('resume',a.user_task)},{message:'恢复前一个',state});assert.equal(r.consultation_task_id,a.user_task.id);assert.notEqual(r.consultation_task_id,b.user_task.id);
 assert.equal(taskRoutingContext(state).tasks.length,2);
});

test('same-role additive query keeps both uncompleted queries with independent local IDs',async()=>{
 const f=await fixture(),a=await f.agent.run({message:'测试开发薪资'},{route:'career',plan:plan(q('测试开发'))});
 const b=await f.agent.run({conversationId:a.conversationId,message:'还有职责'},{route:'career',plan:plan(q('测试开发','tasks')),task_link:link('append',a.user_task)});
 const state=(await f.repository.read(a.conversationId)).state,p=restoreConsultation(state,b.user_task.id);
 assert.equal(p.plan.queries.length,2);assert.equal(new Set(p.plan.queries.map(q=>q.id)).size,2);
 f.ready.add('测试开发');const done=await f.agent.run({conversationId:a.conversationId,message:'继续'},consultationResumeIntent('继续',state,b.user_task.id));assert.equal(done.user_task.status,'completed');
});

test('background completion updates its own task and preserves foreground and duplicate event identity',async()=>{
 const f=await fixture(),a=await f.agent.run({message:'后台旧咨询'},{route:'career',plan:plan(q('数据分析'))});
 const b=await f.agent.run({conversationId:a.conversationId,message:'另一项咨询'},{route:'career',plan:plan(q('测试开发'))});
 f.ready.add('数据分析');
 const deliver=()=>f.agent.run({conversationId:a.conversationId,message:'后台旧咨询'},{route:'career',resume_consultation:true,plan:plan(q('数据分析'))},{preparationEvent:'event-1',preparationTask:a.user_task.id});
 const t=await deliver(),record=await f.repository.read(a.conversationId);
 assert.equal(t.user_task.id,a.user_task.id);assert.equal(t.background_completion,true);assert.equal(t.user_task.status,'completed');
 assert.equal(record.state.userTasks.activeTaskId,b.user_task.id);assert.equal(record.state.insightPending.taskId,b.user_task.id);
 const again=await deliver();assert.equal(again.turnId,t.turnId);assert.equal((await f.repository.read(a.conversationId)).turns.length,3);
});

test('resume uses stored scope even when the model restates a broader role',async()=>{
 const f=await fixture(),a=await f.agent.run({message:'专业方向薪资'},{route:'career',plan:plan(q('自动化测试开发','salary','上海'))});
 const state=(await f.repository.read(a.conversationId)).state;
 const semantic=validateRecognizedIntent({type:'consultation',relation:'resume',task_link:link('resume',a.user_task),plan:plan(q('软件开发'))},{message:'继续原问题',state});
 assert.equal(semantic.resume_consultation,true);assert.equal(semantic.plan.queries[0].role,'自动化测试开发');assert.deepEqual(semantic.plan.queries[0].filters,{city:['上海']});
});

test('edited conversation restores task history and excludes evidence from removed branches',()=>{
 const state={history:[],filters:{},recent:[],compared:[]},query=q('测试开发'),a=beginUserTask(state,{message:'旧问题',queries:[query]});finishUserTask(state,a,[],{turnId:'a'});
 const previous={at:1,message:'旧问题',turn:{turnId:'a',answer:'待准备'},context:conversationSnapshot(state)};
 const b=beginUserTask(state,{message:'新分支',queries:[q('数据分析')]});rememberTaskEvidence(state,b,[evidence(q('数据分析'),publication('数据分析'))],'b');
 const record={id:randomUUID(),updated:2,state,turns:[previous,{at:2,message:'新分支',turn:{turnId:'b',answer:'已回答'},context:conversationSnapshot(state)}]};
 const edited=reviseConversation(record,{editTurnId:'b',expectedSessionUpdated:2});
 assert(!edited.state.userTasks.tasks[b.id]);assert(edited.state.userTasks.tasks[a.id]);assert.equal(reusableTaskEvidence(edited.state,q('数据分析'),publication('数据分析')),null);
});

test('matching binds the effective profile scope and separately verifies market requirements',()=>{
 const state={},target={id:'t1',role:'测试开发',filters:{},count:1,market_when:'always',market_metrics:['salary']},run=beginUserTask(state,{message:'推荐并查看薪资',targets:[target]});
 const effective={...target,filters:{city:['上海']},filter_groups:[{employment_type:['实习']}]};bindMatchingNeeds(state,run,[effective]);
 const t={turnId:'bound'};finishUserTask(state,run,[{key:matchingIdentity(effective),status:'completed',profileVersion:'v2'}],t);
 assert.equal(t.user_task.status,'partial');assert.equal(t.requirement_check.remaining.length,1);assert.deepEqual(run.task.needs[0].requestedTarget.filters,{});assert.deepEqual(run.task.needs[0].target.filters,{city:['上海']});
 assert.notEqual(matchingIdentity(effective),matchingIdentity({...effective,preferences:{student:'需要在读可投'}}));
});

test('insufficient salary evidence keeps a resumable task even when the query returned successfully',async()=>{
 const f=await fixture();f.ready.add('测试开发');const base=f.options.store.query;f.options.store.query=async(p,pub)=>(await base(p,pub)).map(e=>({...e,statistics:{...e.statistics,salary_count:0}}));
 const a=await f.agent.run({message:'薪资'},{route:'career',plan:plan(q('测试开发'))});assert.equal(a.user_task.status,'pending');
 let state=(await f.repository.read(a.conversationId)).state;assert(taskRoutingContext(state).tasks[0].can_resume_consultation);
 f.options.store.query=base;const b=await f.agent.run({conversationId:a.conversationId,message:'继续'},consultationResumeIntent('继续',state,a.user_task.id));assert.equal(b.user_task.status,'completed');
});

test('resuming a partial task revalidates completed subquestion publication instead of serving stale evidence',async()=>{
 const f=await fixture();f.ready.add('测试开发');const base=f.options.store.query;
 f.options.store.query=async(p,pub)=>{if(p.queries[0].metric==='tasks')throw Error('temporary');return base(p,pub);};
 const p=plan(q('测试开发'));p.queries.push({...q('测试开发','tasks'),id:'q2'});
 p.answer_goals=[{id:'g1',kind:'fact',question:'薪资',query_ids:['q1']},{id:'g2',kind:'overview',question:'职责',query_ids:['q2']}];
 const a=await f.agent.run({message:'薪资和职责'},{route:'career',plan:p});assert.equal(a.user_task.status,'partial');
 f.setRevision('2');f.options.store.query=base;const state=(await f.repository.read(a.conversationId)).state;
 const b=await f.agent.run({conversationId:a.conversationId,message:'继续'},consultationResumeIntent('继续',state,a.user_task.id));
 assert.equal(b.user_task.status,'completed');assert(b.result.evidence.every(e=>e.provenance.revision==='2'));assert.equal(f.queries.filter(qs=>qs.some(q=>q.metric==='salary')).length,2);
});
