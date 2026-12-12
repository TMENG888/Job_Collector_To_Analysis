// Link only by persisted job identity. Similar role names are not interchangeable.
export const isTrainingAction=a=>['training','cancel_training','resume_training'].includes(a?.operation);
export const trainingJobId=a=>isTrainingAction(a)?a.jobId||a.receipt?.id||null:null;
export function trainingOnlyTurn(turn){
  const r=turn?.result,a=r?.action;
  if(!isTrainingAction(a)||r.additionalActions?.length||r.sources?.length||r.gaps?.length||turn.blocks?.length||turn.warning)return false;
  const answer=String(turn.answer||'').trim();
  return !answer||[r.message,a.message,a.receipt?.message].some(s=>s&&String(s).trim()===answer);
}
export function trainingArtifactForAction(action,artifacts=[]){
  const jobId=trainingJobId(action);
  return jobId?artifacts.find(a=>a.kind==='training'&&a.jobId===jobId)||null:null;
}
export function trainingReceiptAction(turn){
  const a=turn?.result?.action;
  return a?.operation==='training'&&a.receipt&&a.status!=='pending'?a:null;
}
export function trainingProgressText(artifact){
  const p=artifact?.run?.progress;
  if(!(Number.isFinite(p?.done)&&Number.isFinite(p?.total)&&p.total>0))return null;
  const percent=Math.min(100,Math.max(0,Math.round(p.done/p.total*1000)/10));
  const phase=artifact.status==='labeling'?'标注':p.phase||'当前阶段';
  return {percent,text:`${phase} ${p.done} / ${p.total} 条（${percent}%）`};
}
export function trainingPhase(artifact){
 const run=artifact?.run||artifact||{},status=artifact?.status||run.status;
 if(status==='awaiting_confirmation')return 'awaiting_confirmation';
 if(['needs_validation','needs_samples'].includes(status))return run.schemaId||run.semanticRecall||run.annotationReadiness?'retrieving':'drafting';
 if(['failed','interrupted','cancelled'].includes(status))return run.failurePhase||(!run.runId?'drafting':'unknown');
 return status;
}
export function trainingResumeLabel(status){
 if(status==='awaiting_confirmation')return '继续训练';
 if(['needs_validation','needs_samples'].includes(status))return '检查并继续';
 return ['failed','interrupted','cancelled','rejected'].includes(status)?'从断点继续':null;
}
