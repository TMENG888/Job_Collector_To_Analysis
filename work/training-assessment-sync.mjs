// Saved assessments are revalidated by readSaved; polling never prepares samples
// or starts a model call. Only a paused, pre-label task can adopt the result.
export const preparationStatuses=['needs_validation','needs_samples','awaiting_confirmation'];
export function assessmentPatch(job,assessment){
  if(job.runId||!preparationStatuses.includes(job.status)||job.inputFile!=='kb://all'||job.trainingScope!=='all')return null;
  const identity=assessment?.identity;
  const matches=identity?.role===job.role&&identity.scope===job.inputFile&&identity.sampleCount===job.sampleCount&&!!job.schemaId&&identity.schemaId===job.schemaId;
  const valid=matches&&assessment.compatible===true&&!assessment.stale;
  const previous=job.savedAssessment;
  if(!valid){
    if(!previous?.valid)return null;
    return {status:'needs_validation',message:'疑似数据评估待重新核验。',progress:null,
      annotationReadiness:{ready:false,status:'needs_semantic_validation'},semanticRecall:null,
      savedAssessment:{...previous,valid:false}};
  }
  // A newer local preparation attempt takes precedence over older saved data.
  const evaluatedAt=previous?.checkedAt||job.updatedAt;
  if(!Number.isFinite(Date.parse(assessment.checkedAt))||Date.parse(assessment.checkedAt)<Date.parse(evaluatedAt))return null;
  const sufficient=assessment.sufficient===true&&assessment.annotationReadiness?.ready===true;
  const signature={checkedAt:assessment.checkedAt,versions:assessment.versions,valid:true,candidates:assessment.candidates,sufficient};
  if(JSON.stringify(previous)===JSON.stringify(signature))return null;
  const status=sufficient?'awaiting_confirmation':assessment.status==='needs_samples'?'needs_samples':'needs_validation';
  const count=Number.isSafeInteger(assessment.candidates)?`疑似数据 ${assessment.candidates.toLocaleString('zh-CN')} 条，`:'';
  const message=sufficient?`${count}已达标。待确认继续训练。`:`${count}${status==='needs_samples'?'未达标。':'待完成评估。'}`;
  return {status,message,progress:null,savedAssessment:signature,
    annotationReadiness:structuredClone(assessment.annotationReadiness),
    semanticRecall:{ready:sufficient,status:assessment.status,coverage:structuredClone(assessment.coverage),
      indexRevision:assessment.versions?.index,uieIdentity:assessment.versions?.extractor,
      embeddingIdentity:assessment.versions?.embedding,policyIdentity:assessment.versions?.policy},
    preparationHistory:job.preparationHistory||{status:job.status,message:job.message,updatedAt:job.updatedAt,
      annotationReadiness:job.annotationReadiness??null,semanticRecall:job.semanticRecall??null}};
}
