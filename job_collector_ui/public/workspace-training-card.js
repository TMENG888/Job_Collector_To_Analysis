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
