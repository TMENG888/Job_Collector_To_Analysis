import {createHash} from 'node:crypto';
import {roleFamilies} from './job_knowledge_schema.mjs';
export const consultationRoleId=role=>'role_'+createHash('sha256').update(role).digest('hex').slice(0,20);
export function registeredRoleNames(role){
  // Expose only pre-existing literal registry entries as catalog metadata.
  // Never run these expressions against the user's request or a JD here.
  const source=roleFamilies.find(f=>f.name===role)?.query?.source||'';
  return [...new Set(source.split('|').filter(s=>s&&!Array.from(s).some(c=>'\\^$.*+?()[]{}'.includes(c))))];
}
export function consultationRoleOptions(catalog){
  return [...new Map((catalog?.roles||[]).filter(r=>r.status==='ready').map(r=>[r.role,r])).values()].map(({role,classification_scope})=>({role_id:consultationRoleId(role),name:role,...(classification_scope?{classification_scope}:{}),...(registeredRoleNames(role).length?{registered_names:registeredRoleNames(role),names_source:'existing_role_family_registry'}:{})}));
}
export const roleOptionsContract=`岗位目录选择合同：available_roles提供本次可用分类器的role_id/name。仅career_plan的target选择使用本合同；consultation计划保留原目标、不选ID，由后续专门节点关联。career_plan的target增加role_id；仅含义和范围相符时选择已有ID并使用对应name。role_id是不透明标识，逐字复制；不同岗位分别选择，不能拼为一个类别。无对应类别或目录未覆盖细分范围时role_id=null，role保留用户明确目标，不能扩大范围迁就目录。分类器可用不等于数据已发布，数据就绪状态以查询工具为准。训练新分类器使用training合同。
统计能力边界：distribution是岗位数量构成；salary是指定范围的薪资统计。比较需让统计口径可比，是否按维度拆分由实际问题与可用证据决定，不能默认生成固定数量的查询。未知经验与明确不限制经验不代表同等资历；观察统计只能支持差异与相关性，不能证明因果。查询范围不得超过用户需求。`;

export function bindConsultationRoles(plan,options){
  if(!plan)return plan;
  if(!Array.isArray(plan.queries))throw Error('invalid_query_plan');
  const byId=new Map(options.map(r=>[r.role_id,r.name]));
  const queries=plan.queries.map(q=>{
    if(!Object.hasOwn(q,'role_id'))throw Error('query_role_selection_required');
    if(q.role_id===null){
      if(typeof q.role!=='string'||!q.role.trim()||options.some(r=>r.name===q.role))throw Error('query_unmatched_role_invalid');
      return q;
    }
    if(typeof q.role_id!=='string'||!byId.has(q.role_id))throw Error('query_role_selection_invalid');
    const role=byId.get(q.role_id);
    if(options.some(r=>r.name===q.role&&r.name!==role))throw Error('query_role_selection_conflict');
    return {...q,role};
  });
  const roles=[...new Set(queries.map(q=>q.role))];
  return {...plan,role:roles.length===1?roles[0]:roles.length>1?'多岗位':plan.role,queries};
}
