import {exactSourceQuote,validateMatchingProfile} from './resume_matching_contract.mjs';
import {profileEvidenceText} from './resume_matching_memory.mjs';
import {isDeepStrictEqual} from 'node:util';

export const profilePlanContract=`画像操作合同：{"type":"profile","steps":[{"operation":"read_profile"}]}。最多4步，每个operation最多一次，仅规划实际请求的操作。
read_profile读取已保存事实；update_profile准备修改确认方案，字段requests:[{target:"本轮技能或职责原词",instruction:"修改要求",evidence:"本轮连续原文"}]，可选if_missing_skill；rematch按已保存画像重新计算；read_results只查看已有推荐。不得互换读取、修改与重新计算。画像身份和附件处理优先遵循profile_library合同。
修改覆盖全部明确要求，每个target/evidence来自本轮原文。条件式单技能补充使用if_missing_skill，在读取画像后判断是否缺少；不能凭记忆判断。明确语境可规范技能拼写，requests仍保留原词和证据，另用skill_name保存规范名称。skill_name用于缺失补充，不用于纠正既有技能内容。无法确定名称时澄清。
新事实保存后才能以新版本重新匹配；未要求重匹配不自动执行。保留未涉及内容，不把学习意愿或建议写成事实，职责归属与熟练程度必须按用户事实记录。steps不能包含采集或训练。`;
export function validateProfilePlan(value,message){
 if(!value||value.type!=='profile'||Object.keys(value).some(k=>!['type','steps'].includes(k))||!Array.isArray(value.steps)||!value.steps.length||value.steps.length>4)throw Error('invalid_profile_plan');
 const seen=new Set();
 const steps=value.steps.map(s=>{
  if(!s||!['read_profile','update_profile','rematch','read_results'].includes(s.operation)||seen.has(s.operation)||Object.keys(s).some(k=>!['operation',...(s.operation==='update_profile'?['requests','if_missing_skill']:[])].includes(k)))throw Error('invalid_profile_step');seen.add(s.operation);
  if(s.operation!=='update_profile')return {...s};
  if(!Array.isArray(s.requests)||!s.requests.length||s.requests.length>8)throw Error('invalid_profile_changes');
  const requests=s.requests.map(r=>{
   if(!r||Object.keys(r).some(k=>!['target','instruction','evidence','skill_name','if_missing_skill'].includes(k))||typeof r.target!=='string'||!r.target.trim()||r.target.length>80||!exactSourceQuote(message,r.target)||typeof r.instruction!=='string'||!r.instruction.trim()||r.instruction.length>500||!exactSourceQuote(message,r.evidence)||r.skill_name!==undefined&&(typeof r.skill_name!=='string'||!r.skill_name.trim()||r.skill_name.length>80))throw Error('invalid_profile_evidence');
   return {...r,target:exactSourceQuote(message,r.target),evidence:exactSourceQuote(message,r.evidence)};
  });
  const nested=requests.filter(r=>r.if_missing_skill!==undefined);
  if(nested.length&&(requests.length!==1||s.if_missing_skill!==undefined&&s.if_missing_skill!==nested[0].if_missing_skill))throw Error('invalid_profile_condition');
  const condition=s.if_missing_skill??nested[0]?.if_missing_skill??(requests.length===1?requests[0].skill_name:undefined);
  if(condition!==undefined){
   if(typeof condition!=='string'||!condition.trim()||condition.length>80||requests.length!==1||requests[0].skill_name&&skillKey(requests[0].skill_name)!==skillKey(condition))throw Error('invalid_profile_condition');
   if(!requests[0].skill_name&&!exactSourceQuote(message,condition))throw Error('invalid_profile_condition_requires_original_skill');
   requests[0].skill_name??=condition;
  }
  for(const r of requests)delete r.if_missing_skill;
  return {...s,requests,...(condition?{if_missing_skill:condition}:{})};
 });
 const update=steps.findIndex(s=>s.operation==='update_profile'),rematch=steps.findIndex(s=>s.operation==='rematch');
 if(update>=0&&rematch>=0&&rematch<update)throw Error('invalid_profile_order');
 return {steps};
}
export const skillKey=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s_.-]/g,'');
export const hasProfileSkill=(profile,name)=>(profile.skills||[]).some(s=>skillKey(s.name)===skillKey(name));
export const profilePatchPrompt=`你是人才画像编辑器。只输出JSON {changes:[{request:0,field:"skills|projects|business_experience",op:"add|replace|remove",index:0,before:null,after:null,evidence:"本轮原话引用"}],reply:"修改摘要"}。
current_profile是当前事实，requests是经过校验的本轮修改目标。每项请求至少对应一条change，并标明从0开始的request编号；一个请求可修改多处。数组index以原画像为准。replace/remove的before必须完整复制该位置原对象；add的index等于原数组长度、before=null。remove的after=null；add/replace的after为完整对象，name/evidence必填；projects还须responsibility。技能可以带qualification表示教程实践、无线上经历等限制，name仍用规范技能名。
逐项执行全部要求，撤回的职责不能残留在其他技能/项目的当前事实中。projects.responsibility只写本人仍实际承担的正向职责；已撤回或他人承担的职责只留在原文evidence中，不写入responsibility，避免检索再次计入。事实被撤回或修正时，检查所有关联条目的当前断言，保留未被撤回的本人职责，不把他人成果计为本人经历。未涉及内容必须保留，不添加猜测。所有after.evidence必须是evidence_pool中的连续原文；每项change.evidence必须来自本轮message。不得用旧证据覆盖新纠正。只提问、不提供新事实不能虚构能力。不得输出summary、query_facets、matching_query，后台会依据修改后的事实重建这些派生文本。不要声称保存或匹配已经成功。`;
export function applyProfileChanges(previous,draft,{message,requests}){
 if(!draft||!Array.isArray(draft.changes)||!draft.changes.length||draft.changes.length>60)throw Error('画像修改草稿缺少changes，原画像保留');
 const next=structuredClone(previous),used=new Set(),covered=new Set();const adds={skills:[],projects:[],business_experience:[]},edits=new Map();
 for(const c of draft.changes){
  if(c&&Number.isInteger(c.request)&&requests[c.request]&&c.evidence===undefined)c.evidence=requests[c.request].evidence;
  if(!c||Object.keys(c).some(k=>!['request','field','op','index','before','after','evidence'].includes(k))||!Number.isInteger(c.request)||!requests[c.request]||!Object.hasOwn(adds,c.field)||!['add','replace','remove'].includes(c.op)||!Number.isInteger(c.index)||c.index<0||!exactSourceQuote(message,c.evidence))throw Error('画像修改字段或原话依据无效，原画像保留');
  const arr=previous[c.field]||[],key=c.field+':'+c.index;
  if(c.op==='add'){if(c.index!==arr.length&&c.index!==arr.length+adds[c.field].length||c.before!==null)throw Error('新增位置无效');}
  else{if(used.has(key)||c.index>=arr.length||!isDeepStrictEqual(c.before,arr[c.index]))throw Error('修改前内容不一致，原画像保留');used.add(key);}
  if(c.op==='remove'){if(c.after!==null)throw Error('删除内容无效');}
  else if(!c.after||typeof c.after.name!=='string'||!c.after.name.trim()||!exactSourceQuote(profileEvidenceText(previous)+'\n'+message,c.after.evidence)||c.field==='projects'&&typeof c.after.responsibility!=='string')throw Error('修改后内容缺少原文证据，原画像保留');
  if(c.op!=='remove'&&c.field==='skills'&&c.after.qualification!==undefined&&(typeof c.after.qualification!=='string'||c.after.qualification.length>300))throw Error('技能程度说明无效');
  if(c.op==='add')adds[c.field].push(c.after);else edits.set(key,c);
  covered.add(c.request);
 }
 if(covered.size!==requests.length)throw Error('修改草稿遗漏用户要求，原画像保留');
 for(const field of Object.keys(adds))next[field]=(previous[field]||[]).flatMap((item,i)=>{const c=edits.get(field+':'+i);return !c?[item]:c.op==='remove'?[]:[c.after];}).concat(adds[field]);
 if(next.skills.length>100||next.projects.length>8||next.business_experience.length>8)throw Error('画像条目过多');
 const keys=next.skills.map(s=>skillKey(s.name));if(new Set(keys).size!==keys.length)throw Error('草稿包含重复技能，原画像保留');
 const skills=next.skills.map(s=>s.name+(s.qualification?`（${s.qualification}）`:'')),tasks=next.projects.map(p=>p.responsibility),business=next.business_experience.map(p=>p.name);
 next.summary=[skills.join('、'),tasks.join('；'),business.join('、')].filter(Boolean).join('。').slice(0,1500);
 next.query_facets=[skills.join('、'),tasks.join('；'),business.join('、'),[...skills,...tasks].join('；')].map(s=>s.slice(0,400));next.matching_query=[...skills,...tasks,...business].join('；').slice(0,220);
 next.reply=typeof draft.reply==='string'?draft.reply.slice(0,800):'画像修改已校验。';
 // A fully emptied profile is valid storage, but cannot start matching until new evidence exists.
 if(next.skills.length)validateMatchingProfile(next,profileEvidenceText(previous)+'\n'+message);
 else if(next.projects.length>8||next.business_experience.length>8)throw Error('画像经历过多');
 return {profile:next,changes:structuredClone(draft.changes)};
}
export const profileReviewPrompt=`核对用户画像修改是否完成。只输出JSON {checks:[{request:0,passed:true,reason:"依据"}],consistent:true,preserved:true,issues:[]}。checks逐项覆盖requests，依据message与前后画像实际事实核对，不凭changes自称完成。
consistent检查当前技能程度、项目场景及职责归属是否存在实质矛盾；preserved检查无关增删和虚构。技能名称存在不证明熟练或生产经历，能力程度应结合qualification和responsibility。evidence允许保留历史原话，历史引用不等于当前事实断言。不评价文风、篇幅或派生文本格式，不新增未请求的纠正；issues只列必须修正的事实字段。`;
export function validateProfileReview(review,count){
 if(!review||!Array.isArray(review.checks)||review.checks.length!==count||new Set(review.checks.map(c=>c.request)).size!==count||review.checks.some(c=>!Number.isInteger(c.request)||c.request<0||c.request>=count||typeof c.passed!=='boolean')||typeof review.consistent!=='boolean'||typeof review.preserved!=='boolean'||!Array.isArray(review.issues))throw Error('画像语义核对返回格式无效');
 return review.consistent&&review.preserved&&review.checks.every(c=>c.passed);
}
