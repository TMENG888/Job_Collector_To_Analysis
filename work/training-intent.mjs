export const trainingNameContract=2;
// Ground model-selected names without treating acronym casing, full-width
// characters or display whitespace as a different requested occupation.
const comparableRole=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
export function validateTrainingRole(role){
  if(typeof role!=='string'||role!==role.trim()||role.length<2||role.length>80||/[\r\n<>，,。；;！？!?：:"“”]/.test(role)||/^(?:一下|一个)|(?:的|吗|么|分类器)$/.test(role))throw Error('invalid_training_role');
  return role;
}
export function validateTrainingIntent(value,{message,state={},now=Date.now()}={}){
  if(!value||Object.keys(value).some(k=>!['type','operation','role','action_id'].includes(k))||!['prepare','correct'].includes(value.operation))throw Error('invalid_training_intent');
  const role=validateTrainingRole(value.role),raw=String(message||'');
  const pending=(state.workspace?.actions||[]).filter(a=>a.operation==='training'&&a.status==='pending'&&a.expiresAt>now);
  const target=value.action_id&&pending.find(a=>a.id===value.action_id);
  if(value.action_id&&!target||value.operation==='correct'&&!target)throw Error('invalid_training_action_reference');
  // Ground a proposed name in this message, or in an explicitly referenced pending
  // training card. Consultation and collection roles are never fallback targets.
  if(!comparableRole(raw).includes(comparableRole(role))&&!(value.operation==='prepare'&&comparableRole(target?.role)===comparableRole(role)))throw Error('invalid_training_role_source');
  if(/```|^\s*>|^(?:简历|履历|岗位原文|岗位职责|日志原文|示例|引用|附件内容)\s*[:：]/m.test(raw))throw Error('invalid_training_request_source');
  return {operation:value.operation,role,...(target?{action_id:target.id}:{})};
}
