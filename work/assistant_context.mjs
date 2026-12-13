import {pendingScopeChoices} from './consultation-scope-choice.mjs';
import {createHash} from 'node:crypto';
import {redactPersonalInfo} from './job_decision_assistant.mjs';
import {collectionDraftView} from './collection_draft_edit.mjs';
import {taskRoutingContext} from './assistant_user_tasks.mjs';

export const contextPolicyVersion='partitioned-v2-primary-task';
export const domainNames=['consultation','collection','training','matching'];
export const entryId=row=>row.turn?.turnId||'legacy-'+createHash('sha256').update(JSON.stringify([row.at,row.message,row.turn?.answer])).digest('hex').slice(0,24);
const clone=v=>v===undefined?undefined:structuredClone(v);
const digest=v=>createHash('sha256').update(JSON.stringify(v??null)).digest('hex');
export const estimateContextTokens=v=>Math.ceil(Buffer.byteLength(typeof v==='string'?v:JSON.stringify(v),'utf8')/2);

export function contextState(state={}){
  if(state.contextMemory?.version===1)return {...clone(state.contextMemory),policy:contextPolicyVersion};
  return {version:1,policy:contextPolicyVersion,revision:0,activeDomain:null,domains:{
    consultation:{plan:clone(state.insightPlan)||null,entries:[],conditions:{},sourceTurnIds:[],legacy:true},
    collection:{focusedTaskId:state.collectionFocused||null,entries:[],sourceTurnIds:[],legacy:true},
    training:{entries:[],sourceTurnIds:[]},matching:{entries:[],sourceTurnIds:[],resultId:state.workspace?.matchingId||null}
  }};
}
export function turnDomain(row){
  const t=row.turn||{},r=t.result||{},a=r.action;
  if(t.background_completion)return null;
  if(r.operation==='usage')return null;
  if(domainNames.includes(t.context_domain))return t.context_domain;
  if(a?.parentTaskId&&/^(?:确认执行采集方案|取消采集方案|确认执行任务|取消任务|重试尚未启动的训练任务)$/.test(row.message))return 'consultation';
  if(r.consultation_task_id||r.plan&&Array.isArray(r.coverage))return 'consultation';
  if(r.mode==='collection'||t.intent_recognition?.route==='collection')return 'collection';
  if(a?.operation==='training'||r.mode==='workspace'&&['training','classifiers'].includes(r.operation))return 'training';
  if(r.mode==='workspace')return 'matching';
  if(t.intent_recognition?.route==='clarify'||r.status==='clarification')return null;
  return 'consultation';
}
export function evidenceReferences(row){
  const id=entryId(row),r=row.turn?.result||{},refs=[];
  if(r.referenced_result)return [r.referenced_result];
  if(r.sources?.length)refs.push({ref:id+':sources',turnId:id,kind:'ordered_sources',count:r.sources.length,orderedIds:r.sources.map(s=>s.key||s.id||s.citation||null),generation:r.scope?.generation||r.provenance?.generation||null});
  for(const e of r.evidence||[])refs.push(e.kind==='catalog'?{ref:id+':evidence:'+e.id,turnId:id,kind:'catalog',resource:e.query.resource,checked_at:e.checked_at,count:e.total}:{ref:id+':evidence:'+e.id,turnId:id,kind:'statistics',role:e.role,metric:e.metric,filters:e.filters,exclude_filters:e.exclude_filters||{},provenance:e.provenance});
  return refs;
}
export function commitContext(record,previous){
  const state=record.state??={},memory=contextState(state);
  const known=new Set((previous?.turns||[]).map(entryId));
  // A caller can write action state without adding a conversation turn.
  const fresh=record.turns.filter(row=>!known.has(entryId(row)));
  for(const row of fresh){
    const domains=row.turn?.result?.operation==='career_plan'?['matching','consultation']:[turnDomain(row)].filter(Boolean);
    for(const domain of domains){
    const id=entryId(row),d=memory.domains[domain];memory.revision++;memory.activeDomain=domain;
    d.entries=[...(d.entries||[]).filter(e=>e.id!==id),{id,user:redactPersonalInfo(String(row.message||'')).slice(0,1500),assistant:redactPersonalInfo(String(row.turn?.answer||'')).slice(0,2000)}].slice(-12);
    d.sourceTurnIds=d.entries.map(e=>e.id);d.legacy=false;d.updatedBy=id;
    const refs=evidenceReferences(row);if(refs.length)d.evidenceRefs=refs;
    if(domain==='consultation'){
      const plan=row.context?.insightPlan||state.insightPlan;
      if(plan){
        const prior=d.conditions||{},next={};
        for(const q of plan.queries||[])for(const [field,value] of Object.entries({role:q.role||plan.role,metric:q.metric,...q.filters,exclude_filters:q.exclude_filters||{}})){
          const key=q.id+'.'+field,old=prior[key];next[key]={value:clone(value),sourceTurnId:old&&digest(old.value)===digest(value)?old.sourceTurnId:id,changedAt:old&&digest(old.value)===digest(value)?old.changedAt:memory.revision};
        }
        d.clearedConditions=Object.keys(prior).filter(k=>!Object.hasOwn(next,k)).map(field=>({field,sourceTurnId:id}));
        d.conditions=next;d.plan=clone(plan);
      }
      d.unresolvedNeeds=clone(state.insightPending?.tasks||[]);
      d.task=clone(state.consultationTask)||null;
      memory.activeUserTask=d.task?.id?{id:d.task.id,domain:'consultation'}:null;
      for(const link of d.task?.relatedActions||[]){const child=memory.domains[link.kind==='training'?'training':'collection'];child.relatedActions=[...(child.relatedActions||[]).filter(a=>a.actionId!==link.actionId),{...clone(link),parentTaskId:d.task.id}].slice(-24);}
    }
    if(domain!=='consultation')memory.activeUserTask={domain,id:domain==='collection'?state.collectionDraftFocus||state.collectionFocused||null:row.turn?.result?.action?.id||null,...(domain==='collection'&&state.collectionDraftFocus?{kind:'collection_draft'}:{})};
    if(domain==='collection'){d.focusedTaskId=clone(state.collectionFocused)||null;d.pendingActionIds=(state.actions||[]).filter(a=>a.status==='pending').map(a=>a.id);}
    if(domain==='training'){d.role=row.turn?.result?.action?.role||state.workspace?.role||null;d.statusRef=row.turn?.result?.action?.id||null;}
    if(domain==='matching'){d.resultId=row.turn?.result?.profile_id?row.turn.turnId:state.workspace?.matchingId||null;d.profileId=state.workspace?.profileId||null;d.profileVersion=state.workspace?.profileVersion||null;d.targetRoles=state.workspace?.profileRoles?.[d.profileId]||state.workspace?.matchingRoles||[state.workspace?.matchingRole].filter(Boolean);d.filters=clone(state.workspace?.matchingFilters)||{};d.exclude_filters=clone(state.workspace?.matchingExcludeFilters)||{};}
    row.turn.context_provenance={policy:contextPolicyVersion,domain,sourceTurnId:id,revision:memory.revision,evidenceRefs:refs};
    if(row.turn.intent_recognition?.context)row.turn.intent_recognition.context.stateDiff={activeDomain:domain,revision:memory.revision,updatedDomain:domain,sourceTurnId:id};
    row.context??={};row.context.contextMemory=clone(memory);
    }
  }
  if(state.userTasks?.activeTaskId)memory.activeUserTask={id:state.userTasks.activeTaskId,domain:'user_task'};
  state.contextMemory=memory;return memory;
}
export function routingContext(state={},message=''){
  const memory=contextState(state),domains={};
  const drafts=collectionDraftView(state);
  for(const name of domainNames){const d=memory.domains[name];domains[name]={...d,entries:undefined,summary:undefined};}
  if(domains.matching&&state.workspace){const w=state.workspace;Object.assign(domains.matching,{profileId:w.profileId||null,profileVersion:w.profileVersion||null,profileBinding:w.profileBinding?.profile_id===w.profileId?clone(w.profileBinding):null,targetRoles:w.profileRoles?.[w.profileId]||[],filters:clone(w.matchingFilters)||{},exclude_filters:clone(w.matchingExcludeFilters)||{}});}
  const entries=domainNames.flatMap(domain=>(memory.domains[domain].entries||[]).slice(-4).map(e=>({...e,domain})));
  const selected=new Set(entries.map(e=>e.id));
  const excluded=domainNames.flatMap(domain=>(memory.domains[domain].entries||[]).filter(e=>!selected.has(e.id)).map(e=>({id:e.id,domain,reason:'outside_routing_window_original_retained'})));
  return {message:redactPersonalInfo(message),policy:contextPolicyVersion,revision:memory.revision,active_domain:memory.activeDomain,active_user_task:memory.activeUserTask||null,pending_consultation:state.insightPending?{task_id:state.insightPending.taskId||state.consultationTask?.id||null,plan:state.insightPending.plan,original_question:state.insightPending.message,related_actions:state.consultationTask?.relatedActions||[],read_only_followup:true}:null,
    pending_scope_choices:pendingScopeChoices(state),user_tasks:taskRoutingContext(state),previous_query_plan:memory.domains.consultation.plan||state.insightPlan||null,previous_career_plan:state.careerPlan||null,previous_career_result:state.careerResult||null,domains,excluded,
    recent_conversation:entries.length?entries:(state.history||[]).slice(-4).map((h,i)=>({id:'legacy-history-'+i,role:h.role,text:redactPersonalInfo(h.text||'')})),
    current_collection_draft:drafts.current,collection_drafts:drafts.candidates,
    pending_clarification:state.collectionClarification||null,
    recent_clarification:state.history?.slice(-4).map(h=>({role:h.role,text:redactPersonalInfo(h.text||'')}))||[],
    pending_collection:(state.actions||[]).filter(a=>a.status==='pending').slice(-1).map(a=>({id:a.id,action:a.action,subject:redactPersonalInfo(a.subject||a.config?.keywords?.[0]||'')})),
    pending_training:(state.workspace?.actions||[]).filter(a=>a.operation==='training'&&a.status==='pending'&&a.expiresAt>Date.now()).map(a=>({id:a.id,role:redactPersonalInfo(a.role)})),
    focused_task:state.collectionFocused||null,
    matching_context:state.workspace?{has_profile:!!(state.workspace.profileId||state.workspace.matchingId),profile_id:state.workspace.profileId,profile_version:state.workspace.profileVersion,roles:state.workspace.profileRoles?.[state.workspace.profileId]||state.workspace.matchingRoles||[state.workspace.matchingRole].filter(Boolean),has_resume:!!state.workspace.pendingResume,filters:clone(state.workspace.matchingFilters)||{},exclude_filters:clone(state.workspace.matchingExcludeFilters)||{}}:null};
}
export function domainHistory(state,domain){
  const memory=contextState(state),d=memory.domains[domain];
  if(!d?.entries?.length)return (state.history||[]).slice(-4).map(h=>({role:h.role,text:redactPersonalInfo(h.text||'')}));
  return d.entries.slice(-3).flatMap(e=>[{role:'user',text:e.user},{role:'assistant',text:e.assistant}]);
}
export function contextDiagnostics(view){return {policy:contextPolicyVersion,revision:view.revision,includedIds:(view.recent_conversation||[]).map(e=>e.id),summarizedIds:view.summary?.coveredEntryIds||[],excludedReasons:view.excluded||[],exclusionPolicy:['full_tool_outputs_replaced_by_refs','action_payloads_never_model_authorization'],estimated_tokens:estimateContextTokens(view)};}
export function applyContextUpdate(state,semantic){if(semantic?.contextUpdate)state.contextMemory=clone(semantic.contextUpdate);}
