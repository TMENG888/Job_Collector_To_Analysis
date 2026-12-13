import {KEYWORD_SEARCH_VERSION} from './insight-keyword-search.mjs';
import {FIELD_KEYWORD_VERSION} from '../job_collector_ui/public/insight-field-keywords.js';
import {SALARY_SERIES_VERSION,hasFocusedSalaryScope} from './insight-salary-series.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {redactPersonalInfo} from './job_decision_assistant.mjs';
import {isKeywordMetric,keywordView} from './insight-keyword-presentation.mjs';

export const userTaskPolicy='user-tasks-v1';
const copy=v=>v==null?v:structuredClone(v);
const stable=v=>JSON.stringify(canonical(v));
function canonical(v){return Array.isArray(v)?v.map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])):v;}
const hash=v=>createHash('sha256').update(stable(v)).digest('hex').slice(0,20);
const terminal=t=>['completed','cancelled'].includes(t.status);
export const queryIdentity=q=>hash({kind:'query',role:q.requested_role||q.role,metric:q.metric,...(isKeywordMetric(q)?{keyword_search:q.keyword_search||null}:{}),...(q.metric==='interviews'?{interview:q.interview_request||(['role_overview','role_topic','topic','compare'].includes(q.interview?.mode)?q.interview:null)}:{}),group:q.group||'none',filters:q.filters||{},exclude_filters:q.exclude_filters||{},filter_groups:q.filter_groups||[]});
export const matchingIdentity=t=>hash({kind:'matching',role:t.role,filters:t.filters||{},exclude_filters:t.exclude_filters||{},filter_groups:t.filter_groups||[],preferences:t.preferences||{},count:t.count});
export function userTaskLedger(state){
 state.userTasks??={version:1,activeTaskId:null,tasks:{}};
 // Migrate the current legacy consultation without dropping its continuation.
 const p=state.insightPending,id=p?.taskId||state.consultationTask?.id;
 if(id&&!state.userTasks.tasks[id]){
  const plan=p?.originalPlan||state.insightPlan||p?.plan;
  const task={id,revision:1,status:p?'pending':'completed',title:p?.message||state.consultationTask?.sourceQuestion||'',needs:[],createdAt:Date.now(),updatedAt:Date.now()};
  for(const q of plan?.queries||[])task.needs.push({id:'need-'+queryIdentity(q),kind:'query',key:queryIdentity(q),query:copy(q),status:p?.tasks?.some(t=>queryIdentity(t)===queryIdentity(q))?'pending':'completed'});
  task.consultation={pending:copy(p),plan:copy(plan),task:copy(state.consultationTask),revision:1};
  state.userTasks.tasks[id]=task;state.userTasks.activeTaskId??=id;
 }
 return state.userTasks;
}
export function taskRoutingContext(state){
 const ledger=userTaskLedger(state);
 return {policy:userTaskPolicy,active_task_id:ledger.activeTaskId,tasks:Object.values(ledger.tasks).map(t=>({id:t.id,revision:t.revision,status:t.status,title:t.title,related_task_id:t.relatedTaskId,needs:t.needs.filter(n=>n.status!=='superseded').map(n=>({id:n.id,kind:n.kind,role:n.query?.role||n.target?.role,metric:n.query?.metric,interview:n.query?.interview,keyword_search:n.query?.keyword_search,filters:n.query?.filters||n.target?.filters,exclude_filters:n.query?.exclude_filters||n.target?.exclude_filters,preferences:n.target?.preferences,count:n.target?.count,status:n.status,question:n.query?.question||n.question})),can_resume_consultation:!!t.consultation?.pending}))};
}
export const taskLinkContract=`用户任务归属：consultation、consultation_status、career_plan及个人推荐应另带task_link对象：{"action":"new|append|revise|resume","task_id":null,"base_revision":null,"drop_need_ids":[]}。根据user_tasks目录选择真实任务，不能编造ID。user_tasks是任务身份和需求状态的权威目录，pending_consultation仅是兼容的单任务视图；恢复更早咨询可选目录中can_resume_consultation=true的任务。
new表示独立新需求，task_id可引用相关历史任务但不修改它；append向未完成任务追加子需求；revise调整未完成任务，drop_need_ids仅列用户明确撤回或被本轮替代的子需求；resume恢复指定未完成任务。非new必须提供task_id和目录中的base_revision，除revise外drop_need_ids为空。
任务归属依据用户目标关系，不仅依据岗位相同或执行未结束。执行能力类型不同不代表必须创建新任务：同一未完成目标下新增所需成果使用append，明确切换独立目标使用new；已完成任务的后续请求使用new并关联原任务。换话题不取消后台操作。每个子需求独立保存范围，市场结论不能充当个人匹配已完成。先确定本轮需求，再由后台检查旧证据能否复用，不为迁就历史结果改变用户要求。`;
export function validateTaskLink(link,state){
 if(link==null)return null;
 const ledger=userTaskLedger(state);
 if(typeof link!=='object'||Array.isArray(link)||Object.keys(link).some(k=>!['action','task_id','base_revision','drop_need_ids'].includes(k))||!['new','append','revise','resume'].includes(link.action))throw Error('invalid_user_task_link');
 const drops=link.drop_need_ids||[];
 if(!Array.isArray(drops)||drops.length>64||drops.some(id=>typeof id!=='string')||link.action!=='revise'&&drops.length)throw Error('invalid_user_task_drops');
 const task=link.task_id?ledger.tasks[link.task_id]:null;
 if(link.task_id&&!task)throw Error('invalid_user_task_reference');
 if(link.action!=='new'){
  if(!task||terminal(task))throw Error('invalid_user_task_not_open');
  if(link.base_revision!==task.revision)throw Error('invalid_user_task_revision');
  if(drops.some(id=>!task.needs.some(n=>n.id===id&&n.status!=='superseded')))throw Error('invalid_user_task_need_reference');
 }
 return {action:link.action,task_id:task?.id||null,base_revision:link.base_revision??null,drop_need_ids:[...new Set(drops)]};
}
export function beginUserTask(state,{link,message,queries=[],targets=[],background=[],catalog=null,resumeId=null,backgroundEvent=false,now=Date.now}={}){
 const ledger=userTaskLedger(state);
 if(resumeId&&!link){const t=ledger.tasks[resumeId];if(t)link={action:'resume',task_id:resumeId,base_revision:t.revision};}
 link=validateTaskLink(link,state)||{action:'new'};
 let task=link.action==='new'?null:ledger.tasks[link.task_id];
 if(!task){task={id:randomUUID(),revision:1,status:'pending',title:redactPersonalInfo(message||'').slice(0,400),relatedTaskId:link.task_id||null,needs:[],createdAt:now(),updatedAt:now()};ledger.tasks[task.id]=task;}
 else if(['append','revise'].includes(link.action)){task.revision++;}
 for(const id of link.drop_need_ids||[]){const n=task.needs.find(n=>n.id===id);n.status='superseded';n.supersededAtRevision=task.revision;}
 const ids=[];
 const add=(kind,key,data)=>{
  let n=task.needs.find(n=>n.key===key&&n.status!=='superseded');
  if(!n){n={id:'need-'+key+'-'+task.revision,kind,key,...copy(data),status:'pending'};task.needs.push(n);}
  if(kind==='matching')n.status='pending'; // A market fact never verifies a profile.
  ids.push(n.id);
 };
 for(const q of queries)add('query',queryIdentity(q),{query:q});
 for(const t of targets)add('matching',matchingIdentity(t),{target:t});
 for(const question of background)add('explanation',hash({kind:'explanation',question}),{question});
 if(catalog)add('catalog',hash({kind:'catalog',catalog}),{catalog,question:message});
 if(task.needs.length>96)throw Error('单个需求任务子项过多，请拆成独立任务');
 if(task.needs.filter(n=>n.kind==='query'&&n.status!=='superseded').length>24)throw Error('单个咨询任务最多保留24项查询，请拆成关联的新任务');
 task.updatedAt=now();if(!backgroundEvent)ledger.activeTaskId=task.id;
 task.status='pending';
 return {id:task.id,revision:task.revision,needIds:ids,action:link.action,task};
}
export function finishUserTask(state,run,outcomes,turn,{now=Date.now}={}){
 const task=state.userTasks?.tasks[run.id];
 if(!task||task.revision!==run.revision)throw Error('user_task_stale_result');
 for(const o of outcomes){const n=task.needs.find(n=>n.key===o.key&&n.status!=='superseded');if(n)Object.assign(n,{status:o.status,reason:o.reason||null,resultTurnId:turn.turnId,profileVersion:o.profileVersion,updatedAt:now()});}
 const active=task.needs.filter(n=>n.status!=='superseded'),remaining=active.filter(n=>n.status!=='completed');
 task.status=!remaining.length&&active.length?'completed':remaining.some(n=>n.status==='waiting_for_confirmation')?'waiting_for_confirmation':active.some(n=>n.status==='completed')?'partial':'pending';
 task.updatedAt=now();
 turn.user_task={id:task.id,revision:task.revision,status:task.status,related_task_id:task.relatedTaskId||null,needs:active.map(n=>({id:n.id,kind:n.kind,role:n.query?.role||n.target?.role,question:n.query?.question||n.question,status:n.status,reason:n.reason}))};
 turn.requirement_check={task_id:task.id,revision:task.revision,status:task.status,completed:active.filter(n=>n.status==='completed').map(n=>n.id),remaining:remaining.map(n=>({id:n.id,status:n.status,reason:n.reason})),next_action:remaining.length?(remaining.some(n=>n.status==='waiting_for_confirmation')?'await_confirmation':'continue_remaining'):'answer'};
 // Final status covers the whole user task; result.status still describes this execution.
 turn.task={...(turn.task||{intent:'user_request',limits:{}}),status:task.status};
 return task;
}
// Bind inherited profile filters before evaluating results; keep the original
// request for audit, but verify the scope that was actually accepted and used.
export function bindMatchingNeeds(state,run,targets){
 const task=state.userTasks?.tasks[run.id];
 if(!task||task.revision!==run.revision)throw Error('user_task_stale_result');
 for(const target of targets){
  const n=task.needs.find(n=>run.needIds.includes(n.id)&&n.kind==='matching'&&n.target.id===target.id);
  if(n){n.requestedTarget??=copy(n.target);n.target=copy(target);n.key=matchingIdentity(target);}
  if(target.market_when==='always')for(const metric of target.market_metrics||[]){
   const q={role:target.role,metric,group:'none',filters:target.filters||{},exclude_filters:target.exclude_filters||{},filter_groups:target.filter_groups||[],question:task.title},key=queryIdentity(q);
   let need=task.needs.find(n=>n.key===key&&n.status!=='superseded');
   if(!need){need={id:'need-'+key+'-'+run.revision,kind:'query',key,query:q,status:'pending'};task.needs.push(need);}
   if(!run.needIds.includes(need.id))run.needIds.push(need.id);
  }
 }
}
export function saveConsultation(state,run){
 const task=state.userTasks.tasks[run.id];
 task.consultation={pending:copy(state.insightPending),plan:copy(state.insightPlan),task:copy(state.consultationTask),revision:run.revision};
}
export function restoreConsultation(state,id){
 const t=userTaskLedger(state).tasks[id],c=t?.consultation;
 if(!c?.pending)throw Error('invalid_consultation_task_reference');
 const pending=copy(c.pending),live=t.needs.filter(n=>n.kind==='query'&&n.status!=='superseded');
 // Recheck publication versions for previously answered subquestions too.
 // query() can reuse current evidence, but stale completed[] must not bypass it.
 const goalPlan=pending.originalPlan||pending.plan;
 pending.plan.queries=live.map((n,i)=>({...copy(n.query),id:'q'+(i+1)}));
 if(goalPlan.answer_goals)pending.plan.answer_goals=remapAnswerGoals([goalPlan],pending.plan.queries);
 pending.tasks=pending.plan.queries.flatMap(q=>{const old=(c.pending.tasks||[]).find(x=>queryIdentity(x)===queryIdentity(q));return old?[{...copy(old),...q}]:[];});
 pending.completed=[];pending.backgroundBlocks=null;
 pending.originalPlan=copy(pending.plan);
 if(!pending.plan.queries.length&&!pending.plan.background?.length)throw Error('user_task_consultation_superseded');
 state.insightPending=pending;state.insightPlan=copy(c.plan);state.consultationTask=copy(c.task);
 return pending;
}
export function mergeConsultationPending(state,run){
 const t=state.userTasks.tasks[run.id],old=t.consultation?.pending,cur=state.insightPending;
 if(!old||old.taskId!==run.id||run.action==='resume')return;
 const withGoals=!!(cur?.originalPlan?.answer_goals||cur?.plan?.answer_goals||old.originalPlan?.answer_goals||old.plan?.answer_goals);
 const live=new Set(t.needs.filter(n=>n.kind==='query'&&n.status!=='superseded'&&(withGoals||n.status!=='completed')).map(n=>n.key));
 const queries=[...((withGoals?cur?.originalPlan:cur?.plan)?.queries||cur?.plan?.queries||[]),...((withGoals?old.originalPlan:old.plan)?.queries||old.plan?.queries||[])].filter(q=>live.has(queryIdentity(q)));
 const unique=[...new Map(queries.map(q=>[queryIdentity(q),q])).values()];
 if(!unique.length)return;
 // Child query IDs are local to each request; re-key the saved union.
 const rows=unique.map((q,i)=>({...q,id:'q'+(i+1)}));
 const goalPlans=[cur?.originalPlan||cur?.plan,old.originalPlan||old.plan].filter(Boolean);
 const goals=goalPlans.some(p=>p.answer_goals)?{answer_goals:remapAnswerGoals(goalPlans,rows)}:{};
 const tasks=rows.map(q=>({...q,...Object.fromEntries(Object.entries([...(cur?.tasks||[]),...(old.tasks||[])].find(t=>queryIdentity(t)===queryIdentity(q))||{}).filter(([k])=>['status','reason','actionId','phase'].includes(k)))}));
 state.insightPending={...(cur||old),taskId:run.id,plan:{...(cur?.plan||old.plan),queries:rows,followup:false,...goals},tasks,completed:[],originalPlan:{...(cur?.plan||old.plan),queries:rows,followup:false,...goals},message:t.title};
}
function remapAnswerGoals(plans,queries){
 const byKey=new Map(queries.map(q=>[queryIdentity(q),q.id])),goals=[],seen=new Set();
 for(const plan of plans)for(const goal of plan.answer_goals||[]){
  const refs=goal.query_ids.map(id=>plan.queries.find(q=>q.id===id)).map(q=>q&&byKey.get(queryIdentity(q)));
  if(refs.some(id=>!id))continue;
  const key=JSON.stringify([goal.kind,goal.question,refs]);if(seen.has(key))continue;seen.add(key);
  goals.push({...goal,id:'g'+(goals.length+1),query_ids:[...new Set(refs)]});
 }
 const uncovered=queries.filter(q=>!goals.some(g=>g.query_ids.includes(q.id)));
 if(uncovered.length)goals.push({id:'g'+(goals.length+1),kind:'fact',question:'尚待完成的咨询',query_ids:uncovered.map(q=>q.id)});
 return goals;
}
export function queryOutcome(q,e,status='answered'){
 const enough=e&&e.role===q.role&&queryIdentity(e)===queryIdentity(q)&&e.statistics&&Number.isFinite(e.statistics.count)&&e.statistics.count>=0&&
  (q.metric==='salary'?e.statistics.salary_count>0&&e.statistics.salary_count<=e.statistics.count:['tasks','skills'].includes(q.metric)?e.statistics.count>0&&(q.keyword_search?e.keyword_result?.version===KEYWORD_SEARCH_VERSION&&e.statistics.keyword_document_count>0:e.items?.length>0):q.metric==='interviews'?e.interview?.sources?.length>0:true);
 return {key:queryIdentity(q),status:status==='answered'&&enough?'completed':status==='failed'?'failed':'pending',reason:status==='answered'&&!enough?'evidence_insufficient':status==='answered'?null:status};
}
export function explanationOutcome(question,complete){return {key:hash({kind:'explanation',question}),status:complete?'completed':'pending',reason:complete?null:'explanation_incomplete'};}
export function rememberTaskEvidence(state,run,rows,turnId){
 state.taskEvidence??={};
 for(const e of rows){if(queryOutcome(e,e).status!=='completed'||!e.provenance?.generation)continue;
  const id=hash({task:run.id,revision:run.revision,query:queryIdentity(e),provenance:e.provenance});
  state.taskEvidence[id]={taskId:run.id,taskRevision:run.revision,turnId,evidence:copy(e)};
 }
 const keys=Object.keys(state.taskEvidence);for(const id of keys.slice(0,Math.max(0,keys.length-128)))delete state.taskEvidence[id];
}
export function reusableTaskEvidence(state,q,publication){
 if(!publication?.id||!publication.version||!publication.rules_hash||publication.revision==null)return null;
 const key=queryIdentity(q);
 for(const [ref,saved] of Object.entries(state.taskEvidence||{}).reverse()){
  const t=state.userTasks?.tasks[saved.taskId],e=saved.evidence,p=e.provenance;
  if(!t||!t.needs.some(n=>n.key===key&&n.status!=='superseded')||t.revision<saved.taskRevision||queryIdentity(e)!==key)continue;
  if(p.generation!==publication.id||p.classifier!==publication.version||p.rules!==publication.rules_hash||String(p.revision)!==String(publication.revision))continue;
  if(['skills','tasks'].includes(q.metric)&&(p.keyword_version!==FIELD_KEYWORD_VERSION||p.keyword_search_version!==KEYWORD_SEARCH_VERSION))continue;
  if(q.metric==='salary'&&!hasFocusedSalaryScope(q)&&e.salary_experience?.version!==SALARY_SERIES_VERSION)continue;
  return {...copy(e),id:q.id,question:q.question,...(q.metric==='salary'?{salary_axis:q.salary_axis||'roles'}:{}),...(isKeywordMetric(q)?{keyword_view:keywordView(q)}:{}),reused_from:{ref,task_id:saved.taskId,revision:saved.taskRevision,turn_id:saved.turnId,validated_generation:publication.id}};
 }
 return null;
}
