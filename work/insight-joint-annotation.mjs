import {semanticPrompt,concreteTechnologyInstructions,requirementCompletenessInstructions,concreteSemanticVersion,validateSemantic,semanticLabelFields} from './insight-semantic-contract.mjs';
import {typedAnnotationPrompt,validateTypedExtraction} from './matching_typed_extraction.mjs';

export const jointAnnotationPrompt=semanticPrompt.replace(/^严格返回JSON.*\n/m,'').replace('fit判断','label判断')+concreteTechnologyInstructions+requirementCompletenessInstructions+`
本次同时完成监督分类标签与语义标签，响应改为JSON对象 {"labels":[{"id":"输入id","label":"include|exclude|review","evidence_id":"D1","skills":[],"tasks":[]}]}。
label对应fit（review对应uncertain），不要重复输出fit或jobs。分类只判断主要职责，evidence_id必须选classification_evidence_options中的职责编号D；不以行业、福利、任职技能偶然出现代替职责。技能与职责两类数组的每项用{name,evidence_id}，skills另有category字段。skills最多30项，tasks最多10项。证据从semantic_evidence_options选择。任职技能从完整岗位证据判断，不局限于职责片段。证据文本将分别用于技能与职责向量检索，必须保留原文明示的熟练程度、参与或独立负责、工作对象和范围，不能只选技术名词而遗漏这些上下文。后台按证据编号保存原文，无需重写原文或生成向量。exclude/review的两类数组为空。信息不足用review。只输出JSON。
目标为销售时：主要承担客户开发、商务谈判与业绩为include；开发CRM软件或做销售报表、不承担销售业绩为exclude。其他目标按主要职责类比。`+`\n另外每条label增加typed_spans对象，用semantic_source_text逐字切分六类原文，不以证据整句替代片段。typed_spans含skills/tasks/education/experience/qualities/limitations六个字符串数组，用于UIE训练，不改变现有词云skills/tasks字段。以下是分类规则，响应外层仍为labels，六类数组放typed_spans，key无需输出：\n`+typedAnnotationPrompt.split('skills：')[1].replace(/^/,'skills：');

// Classification proof is validated separately by validateLabels, against duties
// only. Invalid classification proof must never grant semantic inclusion.
export function validateJointSemantics(payload,batch,classified){
  const fitEvidenceById=new Map();
  for(const sample of batch){
    const label=classified.find(r=>r.id===sample.sourceId);
    const proof=sample.options?.find(o=>o.quote===label?.evidence);
    if(['include','exclude'].includes(label?.label)&&proof&&sample.model_body.includes(proof.quote))fitEvidenceById.set(sample.id,{...proof,field:'normalized_duties',source:'validated_classification'});
  }
  const rows=validateSemantic({jobs:payload.labels.map(item=>{
    const label=classified.find(r=>r.id===batch.find(s=>s.id===item.id)?.sourceId)?.label;
    return {...item,fit:label==='review'?'uncertain':label};
  })},batch.map(s=>({...s,key:s.semantic_key,options:s.semantic_options})),{fitEvidenceById}).rows.map(row=>({...row,...(row.requirements_complete!==undefined?{contractVersion:concreteSemanticVersion}:{})}));
  for(const item of payload.labels){
    const sample=batch.find(s=>s.id===item.id),row=rows.find(r=>r.key===sample?.semantic_key);
    if(item.typed_spans===undefined){if(sample?.typed_required)throw Error('缺少UIE分类片段标注');continue;}
    if(!row||typeof sample.body!=='string')throw Error('分类片段缺少原始JD');
    row.typed_spans=validateTypedExtraction({documents:[{key:sample.semantic_key,...item.typed_spans}]},[{key:sample.semantic_key,kind:'jd',text:sample.body}])[sample.semantic_key];
  }
  return rows;
}

export function summarizeJointSemantics(rows){
  const fields={};
  for(const field of semanticLabelFields){
    const counts=new Map();let taggedRows=0;
    for(const row of rows.filter(r=>r.fit==='include')){
      const names=new Set((row[field]||[]).map(t=>t.name).filter(Boolean));
      if(names.size)taggedRows++;
      for(const name of names)counts.set(name,(counts.get(name)||0)+1);
    }
    fields[field]={taggedRows,mentions:[...counts.values()].reduce((a,b)=>a+b,0),unique:counts.size,top:[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,12).map(([name,count])=>({name,count}))};
  }
  return {sampled:rows.length,accepted:rows.filter(r=>r.fit==='include').length,fields};
}
