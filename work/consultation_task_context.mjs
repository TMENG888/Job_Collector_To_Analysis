
import {userTaskLedger} from './assistant_user_tasks.mjs';
export const consultationTaskId=state=>state.insightPending?.taskId||state.consultationTask?.id||null;
export function consultationResumeIntent(message,state,taskId){
 const ledger=userTaskLedger(state),id=taskId||ledger.activeTaskId||consultationTaskId(state);
 const pending=ledger.tasks[id]?.consultation?.pending||(state.insightPending?.taskId===id?state.insightPending:null);
 if(!pending?.plan)throw Error('invalid_consultation_task_reference');
 return {message,route:'career',resume_consultation:true,consultation_task_id:id,plan:pending.plan,diagnostic:{phase:'intent',status:'recognized',route:'career',intent_type:'consultation_status',action:'none',guard:'read_only_pending_consultation'}};
}
export const linkedAction=(state,id)=>[...(state.actions||[]),...(state.workspace?.actions||[])].find(a=>a.id===id);
export function linkConsultationAction(state,action,{taskId,role}){
 if(!action)return null;
 const stored=linkedAction(state,action.id);
 if(stored){stored.parentTaskId=taskId;if(action.operation==='training')stored.operation='training';stored.consultationRole=role;}
 return {...action,parentTaskId:taskId,consultationRole:role};
}
export function relatedStatusText(s){
 if(s.error)return `“${s.role}”的${s.kind==='training'?'训练':'采集'}状态暂时读取失败，不能据此判断已完成。`;
 const label=s.kind==='training'?'分类器训练':'补采';
 if(s.status==='pending_confirmation')return `“${s.role}”的${label}方案仍待确认，尚未启动；当前还不能查询原问题中的岗位数据。`;
 if(s.status==='cancelled')return `“${s.role}”的${label}已取消，当前尚无可查询数据。`;
 if(s.status==='expired')return `“${s.role}”的${label}确认卡已过期，尚未通过此卡启动；当前数据仍未就绪。`;
 const status={running:'正在采集',paused:'已暂停',failed:'失败',interrupted:'中断',completed:'已完成',partial:'部分完成',queued:'等待执行',drafting:'正在生成训练规范',labeling:'正在标注',training:'正在训练',classifying:'正在分类',preparing_data:'正在准备发布',needs_samples:'需要补充样本',rejected:'未通过评测',cancelled:'已取消'}[s.status]||'状态待核对';
 return `“${s.role}”${label}${status}${s.rows!=null?`，已采集 ${s.rows} 条`:''}${s.progress?.total?`（${s.progress.done||0}/${s.progress.total}）`:''}。${s.message?String(s.message).slice(0,180)+'。':''}岗位数据尚未发布，暂时不能完成原问题的查询。`;
}
