import {entryId} from './assistant_context.mjs';
const fields=['userTasks','contextMemory','workspace','goal','task','discussion','queryScope','salaryFocus','interviewFocus','filters','roleQuestion','history','recent','compared','cacheKey','collectionFocused','collectionDraftFocus','collectionRecent','collectionClarification','matchingFocus','insightPlan','insightPending','consultationTask','preparationConsultations','careerPlan','careerResult','catalogQuery'];
fields.push('materialContext','consultationScopes');
export const turnIdentity=(row,index)=>entryId(row);
export const conversationSnapshot=state=>{
  const snapshot=structuredClone(Object.fromEntries(fields.filter(key=>key!=='workspace'&&state[key]!==undefined).map(key=>[key,state[key]])));
  if(state.workspace)snapshot.workspace=Object.fromEntries(['role','matchingId','matchingRole','matchingRoles','matchingFilters','matchingExcludeFilters','matchingTargets','matchingSessionId'].filter(k=>state.workspace[k]!==undefined).map(k=>[k,structuredClone(state.workspace[k])]));
  return snapshot;
};
export function resolveEditedTurn(record,{editTurnId,expectedSessionUpdated}){
  if(!record||typeof editTurnId!=='string'||!Number.isFinite(expectedSessionUpdated)||expectedSessionUpdated!==record.updated)throw Error('会话已更新，请重新打开会话后再编辑；未发起模型请求');
  const index=record.turns.findIndex((row,i)=>turnIdentity(row,i)===editTurnId||!row.turn.turnId&&`legacy:${i}:${row.at}`===editTurnId);
  if(index<0||['确认执行采集方案','取消采集方案','确认执行任务','取消任务'].includes(record.turns[index].message))throw Error('原提问不存在或为操作回执，请重新打开会话后再编辑');
  return {index,row:record.turns[index]};
}
export function reviseConversation(record,body,now=Date.now){
  const {editTurnId}=body,{index}=resolveEditedTurn(record,body);
  const kept=record.turns.slice(0,index),removed=record.turns.slice(index),previous=kept.at(-1)||(record.archiveContext?{context:record.archiveContext}:null);
  const context=previous?.context||{filters:previous?.turn.filters||{},goal:previous?.turn.goal,task:previous?.turn.task,history:kept.flatMap(row=>[{role:'user',text:row.message.slice(0,1500)},{role:'assistant',text:row.turn.answer.slice(0,1800)}]).slice(-12),recent:previous?.turn.result?.sources?.slice(0,8)||[],compared:[],cacheKey:record.state.cacheKey};
  const removedActions=new Set(removed.map(row=>row.turn.result?.action?.id).filter(Boolean));
  const actions=(record.state.actions||[]).map(plan=>plan.status==='pending'&&removedActions.has(plan.id)?{...plan,status:'cancelled',receipt:{message:'原提问已修改，未执行的旧方案已取消。'}}:plan);
  const workspace=structuredClone(record.state.workspace);
  if(workspace){
    for(const key of ['role','matchingId','matchingRole','matchingRoles','matchingFilters','matchingExcludeFilters','matchingTargets','matchingSessionId','pendingResume'])delete workspace[key];
    Object.assign(workspace,structuredClone(previous?.context?.workspace||{}));
  }
  if(workspace)for(const action of workspace.actions||[])if(action.status==='pending'&&removedActions.has(action.id)){action.status='cancelled';delete action.payload;}
  return {...record,turns:kept,state:{filters:{},history:[],recent:[],compared:[],...conversationSnapshot(context),taskEvidence:record.state.taskEvidence,actions,workspace},revisions:[...(record.revisions||[]),{at:now(),from:editTurnId,turns:removed}].slice(-20)};
}
