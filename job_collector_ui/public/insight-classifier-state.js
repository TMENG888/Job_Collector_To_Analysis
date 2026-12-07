const percent=value=>value==null?'未提供':(value*100).toFixed(1)+'%';
export function classifierSnapshotIdentity(state){
  if(state?.analysis?.mode==='candidate-trial'&&state.analysis.ready&&state.analysis.runId)return {runId:state.analysis.runId,experimental:true};
  const model=state?.screeningModel||state?.activeModel;
  if(!state?.screening?.ready||!model?.version)return null;
  return {version:model.version,sha256:model.sha256||model.artifact_sha256,threshold:model.threshold,runId:model.id||'',experimental:false};
}
export function reportMatchesClassifier(report,classifier){
  if(!report||!classifier)return false;
  return (!classifier.version||report.role_classifier?.version===classifier.version)&&
    (!classifier.sha256||report.role_classifier?.artifact_sha256===classifier.sha256)&&
    (classifier.threshold==null||report.role_classifier?.threshold===classifier.threshold)&&
    (report.qwen_classification?.run_id||'')===(classifier.runId||'')&&!!report.experimental===!!classifier.experimental;
}
export function classifierAcceptanceIssues(evaluation){
  if(!evaluation||evaluation.eligible===true)return [];
  const issues=[],test=evaluation.test,validation=evaluation.validation;
  const count=(value,min,label)=>{if(!Number.isFinite(value)||value<min)issues.push(`${label} ${Number.isFinite(value)?value:'未提供'}，需 ≥${min}`);};
  const score=(value,min,label)=>{if(!Number.isFinite(value)||value<min)issues.push(`${label} ${percent(value)}，需 ≥${min*100}%`);};
  count(test?.n,40,'测试样本');count(test?.positive,10,'测试正例');count(test?.negative,10,'测试负例');
  score(test?.precision,.85,'测试精确率');score(test?.recall,.65,'测试召回率');
  score(validation?.precision,.85,'验证精确率');score(validation?.recall,.65,'验证召回率');
  if(evaluation.deploymentEligible===false)issues.push('额外发布验收未通过');
  return issues.length?issues:['发布验收未通过，保留本轮标签'];
}
export function classifierAnalysisState(state){
  const role=state?.screening?.role||'当前岗位',run=state?.run;
  if(!state)return {kind:'loading',title:'正在读取分类器',reason:'正在核对当前数据集的模型状态…'};
  if(state.screening?.ready===true)return {kind:'ready',title:role+' · 可分析',reason:run?.status==='completed'&&run.eligible===false?'使用已有合格模型；本轮候选未替换。':'使用当前岗位的合格专用分类器。'};
  if(state.analysis?.ready===true&&state.analysis.mode==='candidate-trial'&&state.analysis.runId===run?.id)return {kind:'trial',title:role+' · 可试分析',reason:'候选未达标，允许全量试分析；结果仅供探索，不替换合格模型。'};
  if(['preparing','labeling','training'].includes(run?.status))return {kind:'pending',title:role+' · 训练中',reason:'训练完成后，可生成全量分析；未达标候选仅供试分析。'};
  if(run?.status==='needs_validation')return {kind:'blocked',title:role+' · 技能职责召回待验证',reason:run.message||'综合阈值尚未完成验证，未开始标注；不能据此判断缺少岗位数据。'};
  if(run?.status==='needs_samples'||run?.status==='failed'&&/正负样本不足|有效正负标签不足/.test(run.message||''))return {kind:'blocked',title:role+' · 待补样',reason:'标签已保留；请核对规范检索词，补充有效正负样本后重新标注。'};
  if(state.analysis?.error)return {kind:'blocked',title:role+' · 模型不可用',reason:state.analysis.error};
  if(run?.status==='completed'&&run.eligible===false)return {kind:'blocked',title:role+' · 候选未达标',reason:classifierAcceptanceIssues(run.evaluation).join('；')+'。需补充有效样本后重新训练。'};
  return {kind:'blocked',title:role+' · 待训练',reason:state.analysis?.error||state.screening?.error||'输入岗位关键词，或从聚类结果选择方向后开始训练。'};
}
export function insightReportContext({report,inputFile='',role='',running=false,normalize=value=>String(value||'')}={}){
  const roleChanged=!!report&&!!role&&role!==(report.detected_role?.name||report.role);
  const stale=!!report&&(normalize(inputFile)!==normalize(report.input_file)||roleChanged);
  return {stale,hideReport:stale&&!running,title:stale&&!running?(roleChanged?'当前岗位类别尚未生成报告':'当前数据集尚未生成报告'):null};
}
