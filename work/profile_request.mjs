import {normalizeMatchingFilters} from './matching_diagnosis.mjs';
import {careerTasks} from './career_plan_contract.mjs';
export function profileRequestSupported(semantic){return !!semantic?.profile_library||['profile_plan','matching','profile','matching_read'].includes(semantic?.workspace_operation);}
export async function profileCareerRequest(body,semantic,state,{matching,store}){
 if(!matching.prepareProfile)return {plan:semantic.career_plan};
 const referenceMessage=body.message;
 const w=state.workspace||{},lib=semantic.profile_library,old=semantic.profile_plan;let base=semantic.career_plan;
 let selection=base?.profile_selection||lib?.selection||{},requests=lib?.requests||[],ifMissingSkill,rematch=!!base||lib?.rematch||semantic.workspace_operation==='matching',readSaved=semantic.workspace_operation==='matching_read';
 if(body.resume!=null&&(!selection.action||selection.action==='auto'))selection={...selection,action:'create'};
 if(old){const edit=old.steps.find(s=>s.operation==='update_profile');if(edit){selection={...selection,action:body.resume?'merge':'update'};requests=edit.requests;ifMissingSkill=edit.if_missing_skill;}
  else selection={action:'read'};rematch=old.steps.some(s=>s.operation==='rematch');readSaved=old.steps.some(s=>s.operation==='read_results');}
 if(semantic.workspace_operation==='profile')selection={action:'read'};
 const catalog=await matching.profileCatalog();
 const metadata=catalog.find(p=>p.profile_id===selection.profile_id)||(!selection.reference&&!selection.profile_id?catalog.find(p=>p.profile_id===w.profileId):null);
 let roles=lib?.target_roles?.length?lib.target_roles:semantic.workspace_roles?.length?semantic.workspace_roles:base?.targets.map(t=>t.role)||(selection.role?[selection.role]:selection.action==='create'?[]:w.profileRoles?.[selection.profile_id||w.profileId]||w.matchingRoles||(metadata?.target_role?[metadata.target_role]:[]));
 const pending=w.profilePending;
 if(pending?.candidateIds?.includes(w.profileId)&&!selection.profile_id&&!selection.reference&&['select','auto'].includes(selection.action||'auto'))selection={...selection,profile_id:w.profileId};
 // Reading an identity is not choosing it to resume a pending recommendation.
 const resumePending=!!(pending&&selection.profile_id&&pending.candidateIds.includes(selection.profile_id)&&['select','auto'].includes(selection.action||'auto')&&!readSaved);
 if(resumePending){
  selection={...pending.selection,...selection};body={...pending.body,conversationId:body.conversationId,message:pending.body.message};
  rematch=pending.rematch;roles=pending.roles;requests=pending.requests;if(lib){lib.filters=pending.filters;lib.exclude_filters=pending.excludeFilters||{};}
  if(pending.plan)base=pending.plan;
 }
 roles=await Promise.all([...new Set(roles)].map(r=>store.resolveRole?store.resolveRole(r):r));
 // Direction compatibility is checked against the resolved profile in prepare_profile.
 // The old active identity cannot block a request to use a different saved profile.
 const rawFilters=lib?.filters||semantic.workspace_filters||{};
 const filters=normalizeMatchingFilters(matching.usesSavedMatchingPolicy?{}:w.matchingFilters||{},rawFilters);
 if(matching.usesSavedMatchingPolicy)for(const [f,v] of Object.entries(rawFilters))if(!v.length)filters[f]=[];
 const excludeFilters=normalizeMatchingFilters(matching.usesSavedMatchingPolicy?{}:w.matchingExcludeFilters||{},lib?.exclude_filters||semantic.workspace_exclude_filters||{});
 if(matching.usesSavedMatchingPolicy)for(const [f,v] of Object.entries(lib?.exclude_filters||semantic.workspace_exclude_filters||{}))if(!v.length)excludeFilters[f]=[];
 const targets=base?base.targets:rematch?roles.map((role,i)=>({id:'t'+(i+1),role,filters,exclude_filters:excludeFilters,count:3,market_metrics:[],market_when:'if_needed'})):[];
 const plan=base?structuredClone(base):{version:2,type:'career_plan',targets,preferences:{student:'',avoid_full_ownership:'',salary:''},tasks:careerTasks(targets)};
 if(new Set(plan.targets.map(t=>t.role)).size>1)throw Error('一份画像只能匹配一个目标岗位方向，请先选择目标方向');
 if(!rematch)plan.targets=[];
 plan.tasks=careerTasks(plan.targets);plan.tasks[0].operation='prepare_profile';
 return {plan,selection,requests,ifMissingSkill,prepareOnly:!rematch,readSaved,resumePending,body,referenceMessage,roles,filters,excludeFilters};
}
