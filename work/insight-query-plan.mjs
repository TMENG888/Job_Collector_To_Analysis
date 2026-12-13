import {answerGoalContract,validateAnswerGoals,goalAllowsCloud} from './consultation-answer-goals.mjs';
import {interviewRoutingContract,validateInterviewRequest} from './interview-request.mjs';
import {canonicalExperienceFilter,canonicalEmploymentFilter} from '../job_collector_ui/public/job-dimensions.js';
import {provinceName,educationGroup,experienceGroup,companySizeGroup} from '../job_collector_ui/public/insight-groups.js';
import {cityName} from '../job_collector_ui/public/insight-cohorts.js';
import {validateCatalogPlan} from './role-catalog-query.mjs';
import {isKeywordMetric,keywordView} from './insight-keyword-presentation.mjs';
import {validateKeywordSearch} from './insight-keyword-search.mjs';
import {technologyCategoryContract} from './insight-keyword-categories.mjs';
export const queryPlanContract=`consultation查询计划JSON结构：{"version":2,"role":"主要岗位或多岗位","followup":false,"queries":[{"id":"q1","role":"本项唯一岗位","question":"本项问题","metric":"count|salary|distribution|skills|tasks|companies|interviews","group":"none|province|city|education|experience|company_size|employment_type|platform","filters":{},"exclude_filters":{}}],"background":[]}。
咨询规划只保留用户的完整目标role和每项问题，不选择分类器、不填写role_id，也不将目标改写成目录名称。后续专门的分类器选择节点依据目标与真实目录独立关联；目录可用不代表数据可查询。
查询能力：count统计岗位数，group=none；salary统计可比较薪资，group=none，同时返回同筛选范围的经验档薪资分位数供区间折线图使用，无需为默认图表逐档扩展查询；distribution统计按group划分的岗位数量，不计算薪资分组；skills/tasks读取JD标注的技能/职责；companies统计发布岗位的公司排行，非招聘人数；interviews读取岗位面经。各能力提供证据，background用于解释、一般原因或建议，不能代替实际JD职责、招聘事实、面经原题或个人匹配证据。查询职业群体的能力需求属于skills，不能仅因用户没有要求词频或强调查库而改成纯常识；纯术语定义、技术原理和通用实现方法才用background。background只承接用户真实的独立目标，不将检索对象的相邻概念、职责分工或技术边界自动扩写为新增问题；局部技术需求必须保留其层次与边界。
职业术语、概念边界及一般方法的解释属于background，可使用空queries；不因用户提到多个职业名称，就自动增加技能、职责或薪资统计。只有回答确实需要本库招聘事实时才安排对应查询。数据库分类目录是统计组织方式，多个称呼归入同一目录不能证明现实职业定义完全相同，也不能用同一聚合结果伪装成两个独立岗位群体的对比。
每项查询仅一个metric和唯一role（面经比较的显示名称可概括多个对象，实际范围使用interview.roles）；比较不同岗位或不同统计范围需分别设定查询。最多24项查询、8项背景问题。background是字符串数组，每项直接写完整待解释的问题，不使用role/question对象。薪资展示可给salary查询附加salary_axis，枚举roles|experience：未限定经验的一般薪资或多岗位对比用roles，横轴岗位名；明确要求按经验年限比较薪资变化时用experience，横轴经验档，不需要人为新增逐档查询。明确某经验档或应届身份的薪资查询直接给文字，不必添加图表。按日期的历史薪资趋势本工具不支持，不能用经验档冒充招聘日期。薪资分组比较也可通过不同filters的salary查询表达，不用岗位数量分布冒充薪资。背景问题带明确目标，结果不足须说明证据缺口，不能用当前数量推断历史变化或预测。
filters与exclude_filters支持province/city/education/experience/company_size/employment_type/platform数组。包含同字段取或，不同字段取且；排除命中任一即剔除。省略字段继承，空数组清除。各子任务地域独立，无范围时全国，不从个人画像或无关任务推断。仅明确关联同一任务且旧范围唯一才followup=true，其他情况不继承。
skills/tasks每个子查询另填keyword_view，互斥枚举wordcloud|text。先理解本项用户希望得到的结论，再判断图表能否直接表达该结论，不能从岗位名称、技能名、问法关键词、涉及岗位数量或所用查询工具推导展示方式。词云的能力仅为展示指定岗位群体中各技能/职责关键词的边际覆盖分布，帮助理解群体的整体内容结构及群体间结构差异；它不表达词与词的关系、条件逻辑、因果或个人与岗位的适配程度。按目标的语义类型选择：描述岗位群体由哪些能力或工作活动构成、比较这些构成的差异，选wordcloud，不要求用户说出统计、分布或图表术语；回答一个特定命题是否成立、解释要素间关系或帮助作出行动决策，选text，即使查询整体词频作为辅助证据也不改变。两类目标以每个子项所需结论区分，而不是看问题是否出现比较、要求等字样。用户明确要求词云时选择wordcloud。个人条件不能通过群体词频证明符合，仍需使用个人与岗位证据核验能力；展示选择不能替代业务路由。用户明确不要图时选text；混合目标按各子需求独立选择，不能整轮统一开图。续问重新判断本轮展示目的，不继承上轮keyword_view；无法确定图表直接服务于本项目标时默认text。此字段仅适用于skills/tasks，不改变查询范围或增加查询；纯概念问题仍用background。
skills/tasks支持keyword_search:{focus:"本项要核实的技术类别或具体对象，概览可留空",terms:["检索词或相关技术名称"],offset:0,limit:60}。该工具在同一岗位、筛选范围、发布版本的全部已提取词及其别名中匹配，不受词云30词展示限制；支持精确、子串和近似拼写，返回标准词、各自覆盖岗位数及原文，近似项不能当成同义词，未命中仅表示已提取词中未发现。terms最多32个，limit最多100；无terms时分页浏览完整词表，has_more表示未读完，不可宣称穷举。用户聚焦某类技术或具体词时保留focus并选择相关检索词；类别下的候选名称由模型据语义提出，仅作为检索建议，实际存在及频次须由工具证实。不要用全岗位热门词替代本项关注的技术层次，不添加无关类别。聚焦部分能力的查询默认keyword_view=text；只有需要岗位整体技能/职责全貌或明确请求词云才选wordcloud。聚焦检索需要词云时另填keyword_chart_requested=true，仅表示用户明确要图，不能默认设为true。续问独立选择关注点及展示，不继承旧图表。
技能与职责查询使用用户在聊天中指定的岗位群体：先筛选岗位，再对筛选后的原文字段统计词频，不能先统计全库词频再挑词。聊天中明确的学历、工作经验及其他范围必须填入对应skills/tasks子查询的filters；同一范围下的技能与职责查询携带相同条件，不让条件只落在薪资或数量查询上。此处学历是精确招聘学历类别，不自动放宽到较低学历；用户给出单个工作年数时映射到现有experience枚举对应档位，不伪称仅统计恰好该年数的岗位。不自动加入经验不限、学历不限、未明确或其他档位；这些类别只有用户明确纳入时才加入。未指定且未明确沿用的经验、学历字段不限制，不能从简历或匹配默认条件擅自补入。未指定任何筛选范围时统计整个目标岗位分类快照。零匹配或没有字段证据时如实返回空结果，不扩大范围，也不请求用户再次手动筛选。查询结果的岗位数、关键词覆盖数和技能/职责图表都必须来自同一筛选范围。
experience枚举：1年以内、1-3年、3-5年、5-10年、10年以上、经验不限、未明确；employment_type枚举：全职、兼职/临时、实习、应届、未明确。同岗位可具有多个用工标签。经验年限、用工身份、在读状态分别处理，不能相互换算；未知不等于明确不限制。模糊偏好不擅设数值。禁止输出SQL、代码和执行授权；不需要查询的咨询可plan=null。`+'\n'+technologyCategoryContract+'\n'+interviewRoutingContract+'\n'+answerGoalContract;
const metrics=new Set(['count','salary','distribution','skills','tasks','companies','interviews']);
export const queryGroups=['none','province','city','education','experience','company_size','employment_type','platform'];
const filterFields=queryGroups.filter(f=>f!=='none');
const canonicalFilter=(field,value)=>field==='province'?provinceName(value)==='未明确'?value:provinceName(value):field==='city'?cityName(value):field==='education'?educationGroup(value):field==='experience'?canonicalExperienceFilter(value):field==='company_size'?companySizeGroup(value):field==='employment_type'?canonicalEmploymentFilter(value):value;
export function isInsightContinuation(message){return /^(?:(?:继续|接着)(?:帮我)?(?:看|分析|回答)?(?:一下)?(?:上次|刚才|之前|原来|原)?(?:那个|的)?(?:问题|分析|回答)(?:吧)?|继续上次分析|继续回答原问题)[。！!\s]*$/.test(String(message).trim());}
export function validateQueryPlan(plan,{previous=null,dependencyQueries=[]}={}){
  if(plan==null)return null;
  if(plan.kind==='catalog')return validateCatalogPlan(plan);
  if(typeof plan!=='object'||Array.isArray(plan)||Object.keys(plan).some(k=>!['version','role','followup','queries','background','answer_goals'].includes(k))||typeof plan.role!=='string'||!plan.role.trim()||plan.role.length>80||typeof plan.followup!=='boolean'||!Array.isArray(plan.queries)||plan.queries.length>24||!Array.isArray(plan.background)||plan.background.length>8||!plan.queries.length&&!plan.background.length)throw Error('invalid_query_plan');
  const ids=new Set();
  const queries=plan.queries.map(raw=>{
    // Interview evidence has no aggregate grouping. Missing empty transport
    // parameters are defaults, never a second natural-language intent decision.
    const q=raw?.metric==='interviews'?{group:'none',filters:{},...raw}:raw;
    if(!q||Object.keys(q).some(k=>!['id','role','role_id','requested_role','question','metric','group','filters','exclude_filters','salary_axis','keyword_view','keyword_search','keyword_chart_requested','interview'].includes(k))||!/^q(?:[1-9]|1\d|2[0-4])$/.test(q.id)||ids.has(q.id)||typeof q.question!=='string'||!q.question.trim()||q.question.length>240||!metrics.has(q.metric)||!queryGroups.includes(q.group)||!q.filters||Array.isArray(q.filters)||typeof q.filters!=='object'||Object.keys(q.filters).some(k=>!filterFields.includes(k)))throw Error('invalid_query_plan');
    if(q.interview!==undefined&&q.metric!=='interviews')throw Error('非面经查询不能携带interview合同');
    const interview=q.interview!==undefined?validateInterviewRequest(q.interview):null;
    if(q.metric==='interviews'&&q.group!=='none')throw Error('面经查询不支持统计分组');
    if(q.keyword_view!==undefined&&(!isKeywordMetric(q)||!['wordcloud','text'].includes(q.keyword_view)))throw Error('invalid_keyword_view');
    if(q.keyword_chart_requested!==undefined&&(!isKeywordMetric(q)||typeof q.keyword_chart_requested!=='boolean'))throw Error('invalid_keyword_chart_request');
    if(q.keyword_search!==undefined&&!isKeywordMetric(q))throw Error('invalid_keyword_search_metric');
    const keyword_search=q.keyword_search===undefined?null:validateKeywordSearch(q.keyword_search);
    if(keyword_search&&(keyword_search.focus||keyword_search.terms.length||keyword_search.categories.length)&&q.keyword_view==='wordcloud'&&q.keyword_chart_requested!==true)throw Error('invalid_keyword_cloud_requires_explicit_request');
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
    return {id:q.id,role:role.trim(),...(q.requested_role?{requested_role:q.requested_role}:{}),...(Object.hasOwn(q,'role_id')?{role_id:q.role_id}:{}),question:q.question.trim(),...(interview?{interview}:{}),metric:q.metric==='count'&&q.group!=='none'?'distribution':q.metric,group:q.group,...(q.salary_axis?{salary_axis:q.salary_axis}:{}),...(isKeywordMetric(q)?{keyword_view:keywordView(q),...(keyword_search?{keyword_search}:{}),...(q.keyword_chart_requested!==undefined?{keyword_chart_requested:q.keyword_chart_requested}:{})}:{}),filters,...(Object.keys(exclude_filters).length?{exclude_filters}:{})};
  });
  if(plan.background.some(s=>typeof s!=='string'||!s.trim()||s.length>240))throw Error('invalid_query_plan');
  // Inheritance is resolved above. A second validation must not reapply old filters.
  const background=plan.background.map(s=>s.trim());
  const measurable=queries.filter(q=>{
    const explanation=!['interviews','skills','tasks'].includes(q.metric)&&/职责|工作内容|做.{0,2}什么|哪些工作|干.{0,2}什么|主要负责/.test(q.question)&&!/数量|岗位量|多少|多不多|机会|招聘|需求量|频次|占比/.test(q.question);
    if(explanation&&!background.some(s=>s.includes(q.role)&&/职责|工作内容|做.{0,2}什么|哪些工作|干.{0,2}什么|主要负责/.test(s)))background.push(q.question);
    if(explanation)q.metric='tasks';
    if(isKeywordMetric(q))q.keyword_view=keywordView(q);
    return true;
  });
  if(background.length>8)throw Error('invalid_query_plan');
  // Background explanations are not database requests. The planner must ask
  // explicitly for JD evidence; words about duties cannot synthesize a query.
  const answer_goals=validateAnswerGoals(plan.answer_goals,measurable,dependencyQueries);
  for(const q of measurable)if(isKeywordMetric(q)&&!goalAllowsCloud(q,{answer_goals}))q.keyword_view='text';
  return {version:2,role:plan.role.trim(),followup:false,queries:measurable,background,...(answer_goals?{answer_goals}:{})};
}
