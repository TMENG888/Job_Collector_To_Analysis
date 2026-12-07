export const schemaJsonRecoveryVersion='schema-punctuation-recovery-v1';

export function recoverSchemaJson(content){
  if(typeof content!=='string'||!content.trim()||content.length>100000)throw Error('规范响应为空或过长，无法恢复');
  const trimmed=content.trim(),fence=trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  const text=fence?fence[1]:trimmed,tokens=[],edits=[];let i=0,index=0;
  const fail=message=>{throw Error('规范格式兜底失败：'+message);};
  const edit=(operation,value,offset)=>{if(edits.length>=8)fail('格式缺损过多');edits.push({operation,value,offset});};
  while(i<text.length){
    if(/\s/.test(text[i])){i++;continue;}
    const start=i,ch=text[i];
    if('{}[]:,'.includes(ch)){tokens.push({type:ch,offset:i++});continue;}
    if(ch==='"'){
      i++;let escaped=false,closed=false;
      while(i<text.length){const c=text[i++];if(escaped){escaped=false;continue;}if(c==='\\'){escaped=true;continue;}if(c==='"'){closed=true;break;}}
      if(!closed)fail('字符串未闭合，不推测缺失文本');
      let value;try{value=JSON.parse(text.slice(start,i));}catch{fail('字符串转义或内容无效');}
      tokens.push({type:'string',value,offset:start});continue;
    }
    const m=text.slice(i).match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=[\s,\]}:]|$)/);
    if(!m)fail('存在无法识别的内容，不删除或猜测字段值');
    tokens.push({type:'literal',value:JSON.parse(m[0]),offset:start});i+=m[0].length;
  }
  const current=()=>tokens[index],offset=()=>current()?.offset??text.length;
  function object(depth,bare=false){
    if(!bare)index++;
    const value={},seen=new Set();let members=0;
    while(true){
      const t=current();
      if(t?.type==='}'){index++;return value;}
      if(!t||t.type===']'){if(!members)fail('空对象未闭合，不能推测内容');edit('insert','}',offset());return value;}
      if(members){
        if(t.type===','){
          index++;
          if(current()?.type==='}'){edit('remove',',',t.offset);index++;return value;}
          if(!current()||current().type===']')fail('逗号之后缺少字段');
        }else if(t.type==='string'&&tokens[index+1]?.type===':')edit('insert',',',t.offset);
        else fail('对象字段分隔不明确');
      }
      const key=current();if(key?.type!=='string'||tokens[index+1]?.type!==':')fail('字段名或冒号缺失');
      if(seen.has(key.value))fail('字段重复：'+key.value);seen.add(key.value);index+=2;
      Object.defineProperty(value,key.value,{value:parseValue(depth+1),enumerable:true,writable:true,configurable:true});members++;
    }
  }
  function array(depth){
    index++;const value=[];
    while(true){
      const t=current();
      if(t?.type===']'){index++;return value;}
      if(!t||t.type==='}'){if(!value.length)fail('空数组未闭合，不能推测内容');edit('insert',']',offset());return value;}
      if(value.length){
        if(t.type===','){
          index++;
          if(current()?.type===']'){edit('remove',',',t.offset);index++;return value;}
          if(!current()||current().type==='}')fail('逗号之后缺少数组项');
        }else if(['string','literal','{','['].includes(t.type))edit('insert',',',t.offset);
        else fail('数组分隔不明确');
      }
      value.push(parseValue(depth+1));
    }
  }
  function parseValue(depth){
    if(depth>32)fail('嵌套过深');const t=current();if(!t)fail('字段值缺失');
    if(t.type==='{')return object(depth);
    if(t.type==='[')return array(depth);
    if(['string','literal'].includes(t.type)){index++;return t.value;}
    fail('字段值缺失或错位');
  }
  let value;
  if(current()?.type==='string'&&tokens[1]?.type===':'){edit('insert','{',0);value=object(0,true);}
  else value=parseValue(0);
  if(index!==tokens.length)fail('存在多份结果或未归属内容');
  if(!value||Array.isArray(value)||typeof value!=='object')fail('根节点不是字段对象');
  return {value,recovery:{version:schemaJsonRecoveryVersion,method:edits.length?'punctuation-recovery':'strict-json',edits,contentUnchanged:true}};
}
