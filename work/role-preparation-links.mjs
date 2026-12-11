// Matching is about the preparation contract, never the wording of a question.
// Filters and questions remain on each consultation; full-library preparation
// is shareable, while collection-scoped operations retain their own owner.
export function matchingRoleTraining(job,identity){
  if(!identity||job.role!==identity.role||job.inputFile!==identity.scope||job.trainingScope!=='all'||job.sampleCount!==identity.sampleCount||['cancelled','completed'].includes(job.status))return false;
  if(identity.schemaId)return job.schemaId===identity.schemaId;
  // A first schema draft has no schema ID yet. Only the same explicitly named
  // role query can share that work; different keyword definitions stay separate.
  return !job.schemaId&&String(job.keywords||'').trim()===identity.role&&['queued','drafting','failed','interrupted'].includes(job.status);
}
export function matchingRolePreparation(w,identity){
  if(w.role!==identity.role||w.scope?.inputFile!==identity.scope||w.scope?.sampleCount!==identity.sampleCount||w.collectionPlan||w.scopeChoice||w.linkedPreparationId||w.externalTraining||['cancelled','superseded','completed'].includes(w.status))return false;
  const schema=w.preparationIdentity?.schema??w.pool?.versions?.schema;
  return identity.schema?schema===identity.schema:w.preparationIdentity?.schema===null;
}
export function trainingLinkState(job,{assessment}={}){
  const active=['preparing','drafting','retrieving','labeling','training','preparing_data','classifying','cancelling'].includes(job.status);
  if(job.status==='needs_validation'&&assessment?.compatible&&assessment.sufficient)return {status:'paused',stage:'training',confirmationStage:null,pauseReason:'linked_training',progress:job.progress||null,message:'原训练任务上次停在索引或样本校验。当前保存的疑似评估已通过，请查看原训练任务并单独确认继续；尚未进入标注训练。'};
  return {status:active?'training':job.status==='completed'?'publishing':'paused',stage:job.status==='completed'?'publication':'training',confirmationStage:null,pauseReason:'linked_training',progress:job.progress||null,
    message:job.status==='completed'?'原分类器训练已完成，岗位数据发布状态仍需核对。':active?`原训练任务正在执行：${job.message||job.status}`:`原训练任务${({queued:'等待启动',needs_validation:'等待索引或样本校验后继续',needs_samples:'样本不足',failed:'失败',interrupted:'已中断',rejected:'等待核对',cancelled:'已取消'})[job.status]||job.status}。${job.message||''} 请查看原训练任务；继续操作需单独确认。`};
}
