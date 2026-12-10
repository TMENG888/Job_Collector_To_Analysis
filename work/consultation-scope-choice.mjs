import {createHash} from 'node:crypto';

export const scopeQueryIdentity=queries=>createHash('sha256').update(JSON.stringify(queries.map(q=>({target:q.requested_role||q.role,question:q.question,metric:q.metric,group:q.group,filters:q.filters,exclude_filters:q.exclude_filters||{}})))).digest('hex');
export function pendingScopeChoices(state){
  return (state.actions||[]).filter(a=>a.operation==='consultation_preparation'&&a.status==='pending'&&a.confirmationStage==='scope').map(a=>({action_id:a.id,revision:a.revision,task_id:a.parentTaskId,target:a.role,candidate:a.scopeChoice?.role,reason:a.scopeChoice?.reason}));
}
export const scopeChoiceIntentContract=`consultation_scope: {"type":"consultation_scope","action_id":"pending_scope_choices中的真实ID","revision":卡片版本,"decision":"accept_scope|prepare_target"}。只用于用户对已展示的职业统计范围替代方案作明确选择。accept_scope表示接受卡片所列分类器的实际范围并继续原咨询；prepare_target表示拒绝替代范围、保留原目标并检查新目标的数据准备条件。两者都不授权采集、付费疑似评估或标注训练，仍须相应卡片单独确认。用户只询问差异、表达犹豫或对象不唯一时不得代为接受；询问解释用consultation，确有选择歧义用clarify。不能根据词语命中推断选择，不因切换范围丢弃其他独立需求。`;
export function validateScopeChoice(value,state){
  if(!value||Object.keys(value).some(k=>!['type','action_id','revision','decision'].includes(k))||!['accept_scope','prepare_target'].includes(value.decision))throw Error('范围选择合同无效');
  const card=pendingScopeChoices(state).find(a=>a.action_id===value.action_id);
  if(!card||value.revision!==card.revision)throw Error('范围确认卡已变化或不属于当前会话');
  return {actionId:value.action_id,revision:value.revision,decision:value.decision};
}
export function applyConfirmedScope(selections,{state,taskId,plan,options}){
  return selections.map(s=>{
    const saved=state.consultationScopes?.[taskId]?.[s.target];
    if(!saved||saved.queryIdentity!==scopeQueryIdentity(plan.queries.filter(q=>(q.requested_role||q.role)===s.target)))return s;
    if(saved.decision==='prepare_target'){
      // A later publication of the requested classifier resolves the gap; the
      // rejection of a substitute must never keep a completed training blocked.
      if(s.status==='matched')return s;
      const exact=options.find(o=>o.name===s.target);
      if(exact)return {...s,status:'matched',role_id:exact.role_id,role:exact.name,reason:'原目标的专用分类器现已可用'};
      return {...s,status:'unmatched',role_id:null,reason:'用户已选择保留原目标，准备专用分类器',reuseFrom:saved.role};
    }
    const current=options.find(o=>o.role_id===saved.role_id&&o.name===saved.role);
    return current?{...s,status:'matched',role_id:saved.role_id,role:saved.role,reason:'用户已确认采用该分类器的实际统计范围',scopeConsent:{action_id:saved.actionId,requested_role:s.target,actual_role:saved.role}}:{...s,status:'uncertain',role_id:null,reason:'已确认的分类器已不在当前可用目录，请重新核对范围'};
  });
}
