// Use the referenced query scope, never the surrounding conversation's filters.
export function companyChartTitle(evidence){
  const fields=filters=>Object.values(filters||{}).filter(Array.isArray).filter(v=>v.length).map(v=>v.join('、')).join(' · ');
  const include=fields(evidence.filters),exclude=fields(evidence.exclude_filters);
  const groups=(evidence.filter_groups||[]).map(fields).filter(Boolean);
  const scope=[include,groups.length?groups.map(g=>`（${g}）`).join(' 或 '):'',exclude?`排除：${exclude}`:''].filter(Boolean).join(' · ')||'全国';
  return [evidence.role,scope,'发布岗位最多的公司','Top 10'].filter(Boolean).join(' · ');
}

export function scopedCompanyChart(block,evidence=[]){
  if(block.type!=='chart'||!block.ref)return block;
  const source=evidence.find(e=>e.id===block.ref&&e.metric==='companies');
  return source?{...block,title:companyChartTitle(source)}:block;
}
