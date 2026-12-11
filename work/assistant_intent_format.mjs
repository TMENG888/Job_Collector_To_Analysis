// A format repair is a separate, metered model request, never a local guess at
// missing punctuation. Keep lexical values intact before validating the contract.
function jsonValues(text){
  const values=[];let rest=text.trim();
  while(rest){
    const punctuation=/^[\s{}\[\],:]+/.exec(rest);
    if(punctuation){rest=rest.slice(punctuation[0].length);continue;}
    const token=/^("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(rest);
    if(!token)throw Error('intent_repair_changed_values');
    values.push(JSON.parse(token[0]));rest=rest.slice(token[0].length);
  }
  return values;
}
const scopeKeys=new Set(['type','route','action','operation','relation','role','roles','subject','topic','quantity','count','position','metric','group','filters','exclude_filters','workspace_roles','workspace_filters','workspace_exclude_filters','task_link','task_id','base_revision','profile_id','artifact_id','action_id','reference','depends_on']);
function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}
const neutralField=(key,value)=>['filters','exclude_filters','workspace_filters','workspace_exclude_filters'].includes(key)&&same(value,{})||key==='group'&&value==='none';
export function validateIntentRepair(original,repaired,{syntax=false}={}){
  if(syntax){
    if(!same(jsonValues(original),jsonValues(JSON.stringify(repaired))))throw Error('intent_repair_changed_values');
    return;
  }
  function checkAdded(value){
    if(!value||typeof value!=='object')return;
    for(const [key,child] of Object.entries(value)){
      if(scopeKeys.has(key)&&!neutralField(key,child))throw Error('intent_repair_changed_scope');
      checkAdded(child);
    }
  }
  function check(before,after){
    if(Array.isArray(before)){
      if(!Array.isArray(after)||before.length!==after.length)throw Error('intent_repair_changed_scope');
      before.forEach((value,i)=>check(value,after[i]));return;
    }
    if(!before||typeof before!=='object')return;
    if(!after||typeof after!=='object')throw Error('intent_repair_changed_scope');
    for(const [key,value] of Object.entries(before)){
      if(scopeKeys.has(key)&&!same(value,after[key]))throw Error('intent_repair_changed_scope');
      // Descriptive background may have the wrong schema; it is not authority
      // for new actions. Missing attachment selection still needs ID validation.
      if(key!=='background')check(value,after[key]);
    }
    for(const [key,value] of Object.entries(after))if(!Object.hasOwn(before,key)){
      if(scopeKeys.has(key)&&!neutralField(key,value))throw Error('intent_repair_changed_scope');
      // A new wrapper cannot conceal newly introduced scope or side effects.
      if(key!=='background')checkAdded(value);
    }
  }
  check(original,repaired);
}

export function intentFailureMessage(code){
  if(code==='intent_timeout')return '本轮需求识别超时，尚未执行查询或操作。已有会话内容已保留，请稍后重试。';
  if(code==='intent_http_401'||code==='intent_http_403')return '模型服务鉴权失败，尚未执行查询或操作。请检查模型服务配置；已有会话内容已保留。';
  if(code==='intent_http_429')return '模型服务请求受限，尚未执行查询或操作。已有会话内容已保留，请稍后重试。';
  if(code==='intent_network_error'||/^intent_http_\d+$/.test(code))return '模型服务连接或响应异常，尚未执行查询或操作。已有会话内容已保留，未自动重发请求。';
  if(code==='intent_response_incomplete')return '模型返回的需求计划不完整，尚未执行查询或操作。已有会话内容已保留，未自动重发请求。';
  return '本轮需求计划格式校验失败，尚未执行查询或操作。已有会话内容已保留。';
}
