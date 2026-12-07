import {canonicalExperienceFilter,canonicalEmploymentFilter} from '../job_collector_ui/public/job-dimensions.js';
import {provinceName,educationGroup,experienceGroup,companySizeGroup} from '../job_collector_ui/public/insight-groups.js';
import {cityName} from '../job_collector_ui/public/insight-cohorts.js';
import {validateCatalogPlan} from './role-catalog-query.mjs';
export const queryPlanContract=`consultation查询计划JSON结构：{"version":2,"role":"主要岗位或多岗位","followup":false,"queries":[{"id":"q1","role":"本项唯一岗位","question":"本项问题","metric":"count|salary|distribution|skills|tasks|companies|interviews","group":"none|province|city|education|experience|company_size|employment_type|platform","filters":{},"exclude_filters":{}}],"background":[]}。
咨询规划只保留用户的完整目标role和每项问题，不选择分类器、不填写role_id，也不将目标改写成目录名称。后续专门的分类器选择节点依据目标与真实目录独立关联；目录可用不代表数据可查询。
查询能力：count统计岗位数，group=none；salary统计可比较薪资，group=none，同时返回同筛选范围的经验档薪资分位数供区间折线图使用，无需为默认图表逐档扩展查询；distribution统计按group划分的岗位数量，不计算薪资分组；skills/tasks读取JD标注的技能/职责；companies统计发布岗位的公司排行，非招聘人数；interviews读取岗位面经。各能力提供证据，background用于解释、一般原因或建议，不能代替实际JD职责、招聘事实、面经原题或个人匹配证据。
职业术语、概念边界及一般方法的解释属于background，可使用空queries；不因用户提到多个职业名称，就自动增加技能、职责或薪资统计。只有回答确实需要本库招聘事实时才安排对应查询。数据库分类目录是统计组织方式，多个称呼归入同一目录不能证明现实职业定义完全相同，也不能用同一聚合结果伪装成两个独立岗位群体的对比。
每项查询仅一个metric和唯一role；比较不同岗位或不同统计范围需分别设定查询。最多24项查询、8项背景问题。background是字符串数组，每项直接写完整待解释的问题，不使用role/question对象。薪资展示可给salary查询附加salary_axis，枚举roles|experience：未限定经验的一般薪资或多岗位对比用roles，横轴岗位名；明确要求按经验年限比较薪资变化时用experience，横轴经验档，不需要人为新增逐档查询。明确某经验档或应届身份的薪资查询直接给文字，不必添加图表。按日期的历史薪资趋势本工具不支持，不能用经验档冒充招聘日期。薪资分组比较也可通过不同filters的salary查询表达，不用岗位数量分布冒充薪资。背景问题带明确目标，结果不足须说明证据缺口，不能用当前数量推断历史变化或预测。
filters与exclude_filters支持province/city/education/experience/company_size/employment_type/platform数组。包含同字段取或，不同字段取且；排除命中任一即剔除。省略字段继承，空数组清除。各子任务地域独立，无范围时全国，不从个人画像或无关任务推断。仅明确关联同一任务且旧范围唯一才followup=true，其他情况不继承。
技能与职责词云使用用户在聊天中指定的岗位群体：先筛选岗位，再对筛选后的原文字段统计词频，不能先统计全库词频再挑词。聊天中明确的学历、工作经验及其他范围必须填入对应skills/tasks子查询的filters；同一范围下的技能与职责查询携带相同条件，不让条件只落在薪资或数量查询上。此处学历是精确招聘学历类别，不自动放宽到较低学历；用户给出单个工作年数时映射到现有experience枚举对应档位，不伪称仅统计恰好该年数的岗位。不自动加入经验不限、学历不限、未明确或其他档位；这些类别只有用户明确纳入时才加入。未指定且未明确沿用的经验、学历字段不限制，不能从简历或匹配默认条件擅自补入。未指定任何筛选范围时统计整个目标岗位分类快照。零匹配或没有字段证据时如实返回空结果，不扩大范围，也不请求用户再次手动筛选。查询结果的岗位数、关键词覆盖数和技能/职责图表都必须来自同一筛选范围。
experience枚举：1年以内、1-3年、3-5年、5-10年、10年以上、经验不限、未明确；employment_type枚举：全职、兼职/临时、实习、应届、未明确。同岗位可具有多个用工标签。经验年限、用工身份、在读状态分别处理，不能相互换算；未知不等于明确不限制。模糊偏好不擅设数值。禁止输出SQL、代码和执行授权；不需要查询的咨询可plan=null。`;
const metrics=new Set(['count','salary','distribution','skills','tasks','companies','interviews']);
export const queryGroups=['none','province','city','education','experience','company_size','employment_type','platform'];
const filterFields=queryGroups.filter(f=>f!=='none');
const canonicalFilter=(field,value)=>field==='province'?provinceName(value)==='未明确'?value:provinceName(value):field==='city'?cityName(value):field==='education'?educationGroup(value):field==='experience'?canonicalExperienceFilter(value):field==='company_size'?companySizeGroup(value):field==='employment_type'?canonicalEmploymentFilter(value):value;
export function isInsightContinuation(message){return /^(?:(?:继续|接着)(?:帮我)?(?:看|分析|回答)?(?:一下)?(?:上次|刚才|之前|原来|原)?(?:那个|的)?(?:问题|分析|回答)(?:吧)?|继续上次分析|继续回答原问题)[。！!\s]*$/.test(String(message).trim());}
export function validateQueryPlan(plan,{previous=null}={}){
  if(plan==null)return null;
  if(plan.kind==='catalog')return validateCatalogPlan(plan);
  if(typeof plan!=='object'||Array.isArray(plan)||Object.keys(plan).some(k=>!['version','role','followup','queries','background'].includes(k))||typeof plan.role!=='string'||!plan.role.trim()||plan.role.length>80||typeof plan.followup!=='boolean'||!Array.isArray(plan.queries)||plan.queries.length>24||!Array.isArray(plan.background)||plan.background.length>8||!plan.queries.length&&!plan.background.length)throw Error('invalid_query_plan');
  const ids=new Set();
  const queries=plan.queries.map(q=>{
    if(!q||Object.keys(q).some(k=>!['id','role','role_id','requested_role','question','metric','group','filters','exclude_filters','salary_axis'].includes(k))||!/^q(?:[1-9]|1\d|2[0-4])$/.test(q.id)||ids.has(q.id)||typeof q.question!=='string'||!q.question.trim()||q.question.length>240||!metrics.has(q.metric)||!queryGroups.includes(q.group)||!q.filters||Array.isArray(q.filters)||typeof q.filters!=='object'||Object.keys(q.filters).some(k=>!filterFields.includes(k)))throw Error('invalid_query_plan');
    if(q.salary_axis!==undefined&&(q.metric!=='salary'||!['roles','experience'].includes(q.salary_axis)))throw Error('invalid_query_plan');
    if(q.requested_role!==undefined&&(typeof q.requested_role!=='string'||!q.requested_role.trim()||q.requested_role.length>80))throw Error('query_requested_role_invalid');
    if(Object.hasOwn(q,'role_id')&&q.role_id!==null&&(typeof q.role_id!=='string'||!/^role_[a-f0-9]{20}$/.test(q.role_id)))throw Error('query_role_selection_invalid');
    const role=q.role??(plan.version===2?null:plan.role);
    if(typeof role!=='string'||!role.trim()||role.length>80)throw Error('query_role_required');
    // Keyword-family counts cannot validate a semantic occupation: a specific
    // title may also contain a generic engineering suffix. The selector checks
    // the full target and questions before any publication query or preparation.
    ids.add(q.id);const filters={};
    for(const field of filterFields){const values=q.filters[field];if(values!==undefined&&(!Array.isArray(values)||values.length>8||values.some(v=>typeof v!=='string'||!v.trim()||v.length>40)))throw Error('invalid_query_plan');if(values?.length)filters[field]=[...new Set(values.map(v=>canonicalFilter(field,v.trim())))];}
    const prior=(previous?.queries||[]).filter(p=>(p.role||previous.role)===role||p.requested_role===role);
    const scopes=[...new Set(prior.map(p=>JSON.stringify([p.filters,p.exclude_filters||{}])))];
    if(plan.followup&&scopes.length===1)for(const [field,values] of Object.entries(prior[0].filters||{}))if(!Object.hasOwn(q.filters,field))filters[field]=values;
    if(plan.followup&&scopes.length>1)for(const field of filterFields){
      const values=prior[0].filters?.[field];
      if(values&&!Object.hasOwn(q.filters,field)&&prior.every(p=>JSON.stringify(p.filters?.[field])===JSON.stringify(values)))filters[field]=values;
    }
    for(const field of ['experience','employment_type'])if(filters[field])filters[field]=filters[field].map(v=>canonicalFilter(field,v));
    const exclude_filters={},rawExclude=q.exclude_filters||{};
    if(!rawExclude||Array.isArray(rawExclude)||typeof rawExclude!=='object'||Object.keys(rawExclude).some(k=>!filterFields.includes(k)))throw Error('invalid_query_exclusion');
    for(const field of filterFields){
      const values=rawExclude[field];
      if(values!==undefined&&(!Array.isArray(values)||values.length>8||values.some(v=>typeof v!=='string'||!v.trim()||v.length>40)))throw Error('invalid_query_exclusion');
      if(values?.length)exclude_filters[field]=[...new Set(values.map(v=>canonicalFilter(field,v.trim())))];
      if(plan.followup&&prior.length&&!Object.hasOwn(rawExclude,field)){
        const old=prior[0].exclude_filters?.[field];if(old&&prior.every(p=>JSON.stringify(p.exclude_filters?.[field])===JSON.stringify(old)))exclude_filters[field]=structuredClone(old);
      }
    }
    if(q.metric==='distribution'&&q.group==='none')throw Error('invalid_query_plan');
    if(q.metric==='salary'&&q.group!=='none')throw Error('invalid_salary_group');
    if(q.metric==='distribution'&&/(?:薪资|工资|待遇)(?:分布|水平)/.test(q.question)&&!/经验|学历|资历/.test(q.question))throw Error('invalid_distribution_question');
    return {id:q.id,role:role.trim(),...(q.requested_role?{requested_role:q.requested_role}:{}),...(Object.hasOwn(q,'role_id')?{role_id:q.role_id}:{}),question:q.question.trim(),metric:q.metric==='count'&&q.group!=='none'?'distribution':q.metric,group:q.group,...(q.salary_axis?{salary_axis:q.salary_axis}:{}),filters,...(Object.keys(exclude_filters).length?{exclude_filters}:{})};
  });
  if(plan.background.some(s=>typeof s!=='string'||!s.trim()||s.length>240))throw Error('invalid_query_plan');
  // Inheritance is resolved above. A second validation must not reapply old filters.
  const background=plan.background.map(s=>s.trim());
  const measurable=queries.filter(q=>{
    const explanation=!['interviews','skills','tasks'].includes(q.metric)&&/职责|工作内容|做.{0,2}什么|哪些工作|干.{0,2}什么|主要负责/.test(q.question)&&!/数量|岗位量|多少|多不多|机会|招聘|需求量|频次|占比/.test(q.question);
    if(explanation&&!background.some(s=>s.includes(q.role)&&/职责|工作内容|做.{0,2}什么|哪些工作|干.{0,2}什么|主要负责/.test(s)))background.push(q.question);
    if(explanation)q.metric='tasks';
    return true;
  });
  if(background.length>8)throw Error('invalid_query_plan');
  // Background explanations are not database requests. The planner must ask
  // explicitly for JD evidence; words about duties cannot synthesize a query.
  return {version:2,role:plan.role.trim(),followup:false,queries:measurable,background};
}
