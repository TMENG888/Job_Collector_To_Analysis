export const coverageVersion='jd-skill-eligibility-v4';
export function requirementCoverage(assessment){
  if(![coverageVersion,'jd-requirement-coverage-v3','jd-requirement-coverage-v2','jd-requirement-coverage-v1','jd-skill-keywords-v1','jd-shared-skills-v2'].includes(assessment?.version)||assessment.complete!==true||!Array.isArray(assessment.items))return null;
  const ids=new Set();for(const r of assessment.items){if(!r.id||ids.has(r.id)||typeof r.optional!=='boolean'||!['met','partial','not_evidenced'].includes(r.status)||!r.jd_evidence||(!r.resume_evidence&&r.status!=='not_evidenced'))return null;ids.add(r.id);}
  const scored=assessment.version===coverageVersion?assessment.items.filter(r=>r.kind==='skill'):assessment.items;
  const main=scored.filter(r=>!r.optional),matched=main.filter(r=>r.status==='met').length,partial=main.filter(r=>r.status==='partial').length;
  const pending=assessment.version==='jd-shared-skills-v2'&&assessment.requirementsComplete!==true;
  return {scope:assessment.version===coverageVersion?'skills':'legacy-capabilities',total:main.length,matched,partial,notEvidenced:main.length-matched-partial,optional:scored.length-main.length,...(pending?{pending:true}:{}),percentage:!pending&&main.length?100*matched/main.length:null};
}
export function coverageRankedJobs(jobs,assessments={}){
  return jobs.map(j=>({...j,ranking:matchingRankEvidence(assessments[j.key])})).toSorted((a,b)=>{
    const x=a.ranking,y=b.ranking;
    // Unknown eligibility remains visible; an absent requirement must not give
    // a weaker skill match unconditional priority over a stronger one.
    return Math.max(0,x.tier-1)-Math.max(0,y.tier-1)||y.evidenceScore-x.evidenceScore||x.tier-y.tier||a.rank-b.rank;
  });
}

export function matchingRankEvidence(assessment){
  const valid=requirementCoverage(assessment);
  if(!valid)return {version:'qualification-evidence-rank-v1',tier:3,status:'unassessed',evidenceScore:0,probability:false,basis:'尚未完成要求核验'};
  if(assessment.version!==coverageVersion)return {version:'legacy-coverage',tier:3,status:'legacy',evidenceScore:valid.percentage||0,probability:false,basis:'历史能力核验，未完成新版资格核验'};
  const qualifications=(assessment.qualifications||[]).filter(q=>!q.optional),conflicts=qualifications.filter(q=>q.status==='conflict'),unknown=qualifications.filter(q=>q.status==='unknown');
  const tier=conflicts.length?2:unknown.length||assessment.qualificationsComplete!==true?1:0;
  const dimensions={};
  for(const kind of ['skill']){
    const rows=assessment.items.filter(r=>r.kind===kind&&!r.optional);let total=0,support=0;
    for(const row of rows){const weight=row.importance==='core'?2:1;total+=weight;support+=weight*(row.status==='met'?1:row.status==='partial'?.4:0);}
    if(total)dimensions[kind]=support/total;
  }
  const values=Object.values(dimensions),evidenceScore=values.length?values.reduce((a,b)=>a+b,0)/values.length:0;
  return {version:'skill-eligibility-rank-v2',tier,status:['no_known_conflict','needs_confirmation','conflict'][tier],qualification_state:qualifications.length?'assessed':'not_stated',evidenceScore,dimensions,conflicts,unknown,probability:false,basis:'明确资格冲突与未核验岗位后置；其余按技能证据排序，待确认资格单独标明，不因未写资格门槛自动优先。技能核心权重2、普通1，部分支持0.4；职责与经历相似度不计分。同分再参考资格状态及技能召回顺序；不是录用概率。'};
}
