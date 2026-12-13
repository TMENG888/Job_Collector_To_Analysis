import {validateProfileSelection} from './profile_library_contract.mjs';
import {exactSourceQuote} from './resume_matching_contract.mjs';
import {bindConsultationRoles} from './consultation-role-options.mjs';
import {normalizeMatchingFilters} from './matching_diagnosis.mjs';
export const careerPlanContract=`career_plan: {"type":"career_plan","targets":[{"id":"t1","role":"目标岗位","role_id":"available_roles的ID或null","filters":{},"exclude_filters":{},"count":3,"market_metrics":[],"market_when":"if_needed"}],"preferences":{"student":"本轮原话引用或空串","avoid_full_ownership":"本轮原话引用或空串","salary":"本轮原话引用或空串"}}。
能力：依赖个人画像的同一目标方向具体岗位推荐，以及这些推荐需要的市场证据。独立的市场统计使用consultation；个人背景的提及本身不构成匹配请求。个人推荐不得作为无需画像的background问题处理。
每个target对应唯一岗位和地域组合，各target必须属于同一目标方向；不同地域可以分项，不能共享未指定地域。最多4项，count为1—5，未指定数量默认3。已有岗位从available_roles选择，缺少等价项保留细分方向。market_metrics只支持count、salary；需要市场统计用always，可能需要补充统计依据用if_needed，无统计诉求为空数组。
preferences只记录本轮连续原文，未涉及为空。学生身份、用工类型、经验年限、职责承担和薪资偏好分开处理，不相互推断，不替模糊偏好设置数值门槛。
执行依赖：匹配须使用已保存画像版本，JD核验须有具体候选，市场查询按各目标需要执行。首次材料先建立画像；补充材料先合并保存，本方向使用保存成功的版本，保存失败不能以旧版冒充新结果。没有材料和已有画像时才请求提供。支持profile_selection选择身份和版本，补充后重匹配使用merge。部分目标不可查询时保留其他有效结果，说明实际缺口。`;
export function validateCareerPlan(value,{message,roleOptions=null}={}){
 if(!value||value.type!=='career_plan'||Object.keys(value).some(k=>!['type','targets','preferences','profile_selection'].includes(k))||!Array.isArray(value.targets)||!value.targets.length||value.targets.length>4)throw Error('invalid_career_plan');
 const ids=new Set(),targets=value.targets.map(t=>{
  if(!t||Object.keys(t).some(k=>!['id','role','role_id','filters','exclude_filters','count','market_metrics','market_when'].includes(k))||!/^t[1-4]$/.test(t.id)||ids.has(t.id)||typeof t.role!=='string'||!t.role.trim()||t.role.length>80||!Number.isInteger(t.count)||t.count<1||t.count>5||!['always','if_needed'].includes(t.market_when)||!Array.isArray(t.market_metrics)||t.market_metrics.length>2||t.market_metrics.some(m=>!['count','salary'].includes(m)))throw Error('invalid_career_target');
  ids.add(t.id);let role=t.role;
  if(roleOptions)role=bindConsultationRoles({role,queries:[{role,role_id:t.role_id}]},roleOptions).queries[0].role;
  const filters=normalizeMatchingFilters({},t.filters||{}),exclude_filters=normalizeMatchingFilters({},t.exclude_filters||{});
  for(const [field,values] of Object.entries(t.filters||{}))if(!values.length)filters[field]=[];
  for(const [field,values] of Object.entries(t.exclude_filters||{}))if(!values.length)exclude_filters[field]=[];
  for(const field of ['city','province'])for(const v of filters[field]||[])if(!message.includes(v))throw Error('career_region_not_in_current_message');
  return {...t,role,filters,...(Object.keys(exclude_filters).length?{exclude_filters}:{}),market_metrics:[...new Set(t.market_metrics)]};
 });
 if(new Set(targets.map(t=>t.role)).size>1)throw Error('invalid_career_single_profile_direction');
 const p=value.preferences;if(!p||Object.keys(p).some(k=>!['student','avoid_full_ownership','salary'].includes(k)))throw Error('invalid_career_preferences');
 const preferences={};for(const k of ['student','avoid_full_ownership','salary']){if(typeof p[k]!=='string'||p[k].length>240||p[k]&&!exactSourceQuote(message,p[k]))throw Error('invalid_career_preference_evidence');preferences[k]=p[k]?exactSourceQuote(message,p[k]):'';}
 // Being enrolled is verified against each JD, not equated with an experience group.
 if(preferences.student)for(const t of targets)if(t.filters.experience&&!/(?:经验|工作年限|只看.{0,4}应届)/.test(message))throw Error('career_student_not_experience_filter');
 return {version:1,type:'career_plan',targets,preferences,...(value.profile_selection?{profile_selection:validateProfileSelection(value.profile_selection)}:{}),tasks:careerTasks(targets)};
}
export function careerTasks(targets){
 const tasks=[{id:'profile',operation:'read_profile',depends_on:[]}];
 for(const t of targets){tasks.push({id:t.id+'_match',operation:'match_jobs',target:t.id,depends_on:['profile']},{id:t.id+'_verify',operation:'verify_jobs',target:t.id,depends_on:[t.id+'_match']});
  if(t.market_metrics.length)tasks.push({id:t.id+'_market',operation:'query_market',target:t.id,depends_on:[t.id+'_verify'],when:t.market_when});}
 tasks.push({id:'answer',operation:'compose_answer',depends_on:targets.length?tasks.filter(t=>t.id!=='profile').map(t=>t.id):['profile']});return tasks;
}
