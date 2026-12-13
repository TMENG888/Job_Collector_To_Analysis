// Semantic decisions come from the planner. Validation never reads user wording.
export const interviewRoutingContract=`面经咨询能力：每个interviews子查询必须带interview对象，且只选择一个mode。结构：{"mode":"role_overview|role_topic|topic|compare","roles":[],"topic":null,"quantity":{"kind":"default|count|all","count":null}}。
先根据本项需要交付的结论选择互斥能力，不按词语、大小写、岗位数量或上一轮路由套用规则：
role_overview：帮助用户了解一个岗位的整体面试准备内容，覆盖多种核心能力；roles恰好一个，topic=null。若需求已经限定技术主题，不能用此能力扩成全岗位题单。
role_topic：在用户明确指定的一个岗位范围内准备某个技术主题；roles恰好一个，topic填写结合上下文消歧后的主题。不能去掉用户的岗位限制。
topic：用户要练习某项技术，但没有要求特定岗位来源；roles必须为空，topic必填。允许跨岗位查找真实题目，不凭技术名称猜测岗位，不因没有岗位名称要求补岗位。
compare：回答多个岗位的面试内容是否重合、共同点和差异，roles填写二至四个实际比较对象，topic可指定比较的技术范围。一个比较目标放在一个子查询，不拆为互不关联的题单；判断仅基于双方证据，不把未发现交集说成绝无重复。
roles保留真实职业名称，能够确定等价称呼时使用一致名称，但不把未知职业强行映射为已有职业。可读取历史上下文解决省略、技术名与库名的歧义；无法可靠消歧才澄清，不按固定词表改名。查询role用于显示本项目标：纯技术填写主题，比较填写比较对象的简短概括；interview.roles才是实际职业限制。
quantity是各链路共享的数量合同：没有明确数量用default/count=null；明确数字用count/count=所需正整数；明确完整范围用all/count=null，不自拟用户没要求的数字。默认岗位概览十道，专题练习八道；不足只列实际命中。比较默认交付共同点与差异，不堆题单。相关问法默认收起，不能靠展开的附加题绕过题量。
多个不同目的拆为独立子查询，每个自行选能力和范围；一轮不能因同一术语出现而统一选mode。续问重新判断本项目的，仅复用用户明确承接的职业或主题。面经工具缺数据不代表职业没有面试，也不需要训练招聘JD分类器；不足应如实返回数据缺口。以上是能力描述，不是题目示例或固定调用顺序。`;
export function validateInterviewRequest(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['mode','roles','topic','quantity'].includes(k)))throw Error('面经查询需要interview能力合同');
  const {mode,roles,topic,quantity}=value;
  if(!['role_overview','role_topic','topic','compare'].includes(mode))throw Error('面经mode须选择一个已注册能力');
  if(!Array.isArray(roles)||roles.length>4||roles.some(r=>typeof r!=='string'||!r.trim()||r.length>80)||new Set(roles).size!==roles.length)throw Error('面经roles范围无效');
  if(topic!==null&&(typeof topic!=='string'||!topic.trim()||topic.length>200))throw Error('面经topic须为主题文字或null');
  if(mode==='topic'&&(roles.length||!topic)||['role_overview','role_topic'].includes(mode)&&roles.length!==1||mode==='role_overview'&&topic!==null||mode==='role_topic'&&!topic||mode==='compare'&&roles.length<2)throw Error('面经能力与岗位/主题参数不相容，不能混用链路');
  if(!quantity||Object.keys(quantity).some(k=>!['kind','count'].includes(k))||!['default','count','all'].includes(quantity.kind)||quantity.kind==='count'&&(!Number.isInteger(quantity.count)||quantity.count<1||quantity.count>1000)||quantity.kind!=='count'&&quantity.count!==null)throw Error('面经quantity须为default/all且count=null，或count且数量为1至1000');
  return {mode,roles:roles.map(r=>r.trim()),topic:topic?.trim()||null,quantity:{...quantity}};
}
export const interviewDisplayLimit=request=>request.quantity.kind==='all'?200:request.quantity.kind==='count'?Math.min(request.quantity.count,200):request.mode==='role_overview'?10:request.mode==='compare'?6:8;
export const interviewPostLimit=request=>request.quantity.kind==='all'?200:request.mode==='compare'?12:Math.min(50,Math.max(6,Math.ceil(interviewDisplayLimit(request)/2)));
