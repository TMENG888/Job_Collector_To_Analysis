export const answerGoalContract=`查询计划另含answer_goals数组，每项为{"id":"g1","question":"用户要求得到的完整结论","kind":"overview|relationship|fact","query_ids":["q1"]}。先确定用户的独立回答目标，再拆解获取证据的查询；获取证据的手段不是新的回答目标，不能把关系判断改写为若干群体概览。每个查询至少服务一个目标，同一目标需要联合使用的查询全部列在query_ids中，不因其分属不同岗位或指标拆成独立目标。overview的输出对象是群体的整体构成：各能力或工作活动分别占有什么位置，可并列观察多个群体的构成差异；比较本身不使它变成relationship。relationship的输出对象是对象之间或要素之间的联系：交集、搭配、互补、共同出现、替代或条件成立，需要联合证据而非独立词频；即使用户希望得到的是一份精炼的能力搭配清单，也必须保留要素之间的联系，不能降格为热门词的清单。fact表示聚焦单项命题的事实核实。先判断所需输出能否由彼此独立的词频分布直接表达，再标记kind，不根据比较对象多少、修饰词或子查询措辞分类。词云只直接服务overview；其他目标的辅助统计仍用text，除非用户明确要求词云。各目标依赖的查询全部具备有效证据后才能回答该目标；独立目标可分别完成。background只保留独立的概念解释需求，不能替代缺失的依赖查询。query_ids只能引用本计划真实查询，禁止生成空依赖目标。`;

export function validateAnswerGoals(raw,queries,dependencyQueries=[]){
  if(raw===undefined)return undefined; // Historical plans are handled conservatively.
  if(!Array.isArray(raw)||raw.length>24||queries.length&&!raw.length)throw Error('invalid_answer_goals');
  const ids=new Set(),available=new Set([...queries,...dependencyQueries].map(q=>q.id));
  for(const g of raw){
    if(!g||Object.keys(g).some(k=>!['id','question','kind','query_ids'].includes(k))||!/^g(?:[1-9]|1\d|2[0-4])$/.test(g.id)||ids.has(g.id)||typeof g.question!=='string'||!g.question.trim()||g.question.length>400||!['overview','relationship','fact'].includes(g.kind)||!Array.isArray(g.query_ids)||!g.query_ids.length||new Set(g.query_ids).size!==g.query_ids.length||g.query_ids.some(id=>!available.has(id)))throw Error('invalid_answer_goals');
    ids.add(g.id);
  }
  if(queries.some(q=>!raw.some(g=>g.query_ids.includes(q.id))))throw Error('invalid_answer_goal_coverage');
  return structuredClone(raw);
}
export function goalAllowsCloud(q,plan){
  if(q.keyword_chart_requested===true||!plan?.answer_goals)return true;
  return plan.answer_goals.some(g=>g.kind==='overview'&&g.query_ids.includes(q.id));
}
export function answerGoalReadiness(plan,evidence){
  const goals=plan.answer_goals??(plan.queries?.length?[{id:'legacy',kind:'fact',question:'本次咨询',query_ids:plan.queries.map(q=>q.id)}]:[]);
  const usable=e=>e&&Number.isFinite(e.statistics?.count)&&e.statistics.count>=0&&
    (e.metric==='salary'?e.statistics.salary_count>0:['skills','tasks'].includes(e.metric)?e.statistics.count>0&&(e.statistics.keyword_document_count>0||e.items?.length>0||e.keyword_result?.items?.length>0):e.metric==='interviews'?e.interview?.sources?.length>0:true);
  const ready=[],blocked=[];
  for(const g of goals){const missing=g.query_ids.filter(id=>!usable(evidence.find(e=>e.id===id)));(missing.length?blocked:ready).push({...g,missing});}
  const allowed=new Set(ready.flatMap(g=>g.query_ids));
  return {ready,blocked,evidence:evidence.filter(e=>allowed.has(e.id)),blockedIds:new Set(blocked.flatMap(g=>g.query_ids).filter(id=>!allowed.has(id)))};
}
export function goalGapBlocks(plan,state){
  if(!state.blocked.length)return [];
  const roles=[...new Set(state.blocked.flatMap(g=>g.missing).map(id=>plan.queries.find(q=>q.id===id)?.requested_role||plan.queries.find(q=>q.id===id)?.role).filter(Boolean))];
  return [{type:'text',refs:[],answer_composed:true,incomplete:true,incomplete_reason:'answer_dependencies_missing',
    text:roles.length?`“${roles.join('”“')}”的岗位证据尚未齐备，暂时无法完成这部分分析。`:'所需岗位证据尚未齐备，暂时无法完成这部分分析。'}];
}
