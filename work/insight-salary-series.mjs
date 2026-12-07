import {experienceGroups,experienceGroup} from '../job_collector_ui/public/job-dimensions.js';
export const SALARY_SERIES_VERSION='salary-experience-quartiles-v1';
export const orderedExperience=experienceGroups.slice(0,5);
export const hasFocusedSalaryScope=q=>['experience','employment_type'].some(k=>q.filters?.[k]?.length)||q.filter_groups?.some(g=>['experience','employment_type'].some(k=>g[k]?.length));
const percentile=(a,p)=>{const at=(a.length-1)*p,lo=Math.floor(at);return a[lo]+(a[Math.ceil(at)]-a[lo])*(at-lo);};
export function salaryExperienceSeries(rows){
 const groups=new Map(experienceGroups.map(name=>[name,[]]));
 for(const row of rows){const name=experienceGroup(row.experience_group||row.experience||'');(groups.get(name)||groups.get('未明确')).push(row);}
 return {version:SALARY_SERIES_VERSION,points:[...groups].map(([name,jobs])=>{
  const values=jobs.filter(r=>r.salaryUsable&&Number.isFinite(r.salary)).map(r=>r.salary).sort((a,b)=>a-b),n=values.length;
  return {name,count:jobs.length,salary_count:n,converted_count:jobs.filter(r=>r.salaryUsable&&Number.isFinite(r.salary)&&r.converted).length,mean:n?values.reduce((a,b)=>a+b,0)/n:null,p25:n>=5?percentile(values,.25):null,median:n>=5?percentile(values,.5):null,p75:n>=5?percentile(values,.75):null};
 })};
}
const normalized=scope=>Object.entries(scope||{}).filter(([,v])=>v?.length).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,[...v].sort()]);
export function salaryRangeCharts(evidence){
 const scopes=new Map();
 for(const e of evidence){
  if(e.metric!=='salary'||hasFocusedSalaryScope(e)||e.salary_experience?.version!==SALARY_SERIES_VERSION||!e.statistics?.salary_count)continue;
  const key=JSON.stringify([normalized(e.filters),normalized(e.exclude_filters),e.filter_groups||[],e.salary_axis||'roles']);
  if(!scopes.has(key))scopes.set(key,[]);scopes.get(key).push(e);
 }
 const charts=[];
 for(const rows of scopes.values())for(let offset=0;offset<rows.length;offset+=6){
  const selected=rows.slice(offset,offset+6),first=selected[0];
  const include=Object.values(first.filters||{}).flat().join('、')||'全国',exclude=Object.values(first.exclude_filters||{}).flat().join('、');
  charts.push({type:'salary_chart',view:'salary_range',axis:first.salary_axis||'roles',refs:selected.map(e=>e.id),title:first.salary_axis==='experience'?'薪资与经验年限':'岗位薪资对比',scope:include+(exclude?'；排除：'+exclude:''),unit:'K/月',version:SALARY_SERIES_VERSION,series:selected.map(e=>({ref:e.id,role:e.requested_role||e.role,classified_role:e.role,overall:e.statistics,points:e.salary_experience.points,provenance:e.provenance}))});
 }
 return charts;
}
export function attachSalaryRangeCharts(blocks,evidence){
 const charts=salaryRangeCharts(evidence);if(!charts.length)return blocks;
 const refs=new Set(charts.flatMap(c=>c.refs));
 // The chart includes an accessible table; avoid repeating the same salary table.
 return [...blocks.filter(b=>!(b.type==='salary_chart'||b.table_id==='salary'&&b.refs?.every(ref=>refs.has(ref))||b.type==='metrics'&&refs.has(b.ref))),...charts];
}
export function validateSalaryRangeChart(block,evidence){
 const expected=salaryRangeCharts(evidence).find(c=>JSON.stringify(c.refs)===JSON.stringify(block.refs));
 if(!expected||JSON.stringify(block)!==JSON.stringify(expected))throw Error('薪资区间图与查询证据不一致');
}
