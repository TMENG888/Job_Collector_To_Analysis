// Compare only identical query scopes; calculations remain outside the language model.
export function salaryComparisons(evidence){
  const groups=new Map();
  for(const e of evidence.filter(e=>e.metric==='salary')){
    const key=JSON.stringify([e.filters||{},e.exclude_filters||{}].map(scope=>Object.entries(scope).filter(([,v])=>v?.length).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,[...v].sort()])));
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(e);
  }
  const result=[];
  for(const entries of groups.values())for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++){
    const a=entries[i],b=entries[j];if(a.role===b.role)continue;
    const valid=[a,b].every(e=>e.statistics.salary_count>0);
    const small=[a,b].some(e=>e.statistics.salary_count>0&&e.statistics.salary_count<5);
    const statistic=small?'mean':'median';
    const comparable=valid&&[a,b].every(e=>Number.isFinite(e.statistics[statistic]));
    const left=a.statistics[statistic],right=b.statistics[statistic];
    result.push({filters:a.filters,...(a.exclude_filters?{exclude_filters:a.exclude_filters}:{}),refs:[a.id,b.id],statistic,small_sample:small,
      experience_controlled:a.filters.experience?.length===1&&!['经验不限','未明确'].includes(a.filters.experience[0]),
      samples:[a,b].map(e=>({role:e.role,n:e.statistics.salary_count,value:e.statistics[statistic]})),
      conclusion:!comparable?'样本不足，不能比较':left===right?'本快照两岗位该指标相同':`本快照${left>right?a.role:b.role}的${statistic==='mean'?'均值':'中位数'}较高`,
      causal:false});
  }
  return result;
}
