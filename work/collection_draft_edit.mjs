import {collectionRoleKey} from './job_assistant_collection_intent.mjs';
import {collectionPlatforms} from './collection_platforms.mjs';
import {collectionChannelAvailable} from './channel_availability.mjs';

const clone=value=>structuredClone(value);
const editable=(p,now)=>p&&['pending','expired'].includes(p.status)&&['create','create_start'].includes(p.action)&&p.config&&now-p.created_at<=30*60*1000;
export function collectionDraftView(state={},now=Date.now()){
  const candidates=(state.actions||[]).filter(p=>editable(p,now));
  const focused=candidates.find(p=>p.id===state.collectionDraftFocus);
  const current=state.contextMemory?.activeDomain&&state.contextMemory.activeDomain!=='collection'?null:focused||(!state.collectionDraftFocus&&candidates.length===1?candidates[0]:null);
  const brief=p=>({id:p.id,version:p.version||1,subject:p.subject||p.config.keywords?.[0],action:p.action,status:now>p.expires_at?'expired':p.status,expires_at:p.expires_at,config:clone(p.config)});
  return {current:current?brief(current):null,candidates:candidates.map(brief)};
}
function fail(message){throw Object.assign(new Error(message),{code:'COLLECTION_INTENT_EDIT_INVALID',question:message+'；原方案保持不变，尚未执行。'});}
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
export function validateCollectionDraftEdit(edit,{state={},message,now=Date.now()}={}){
  if(!object(edit)||Object.keys(edit).some(k=>!['action_id','base_version','subject','changes'].includes(k)))fail('修改计划字段无效');
  const view=collectionDraftView(state,now),target=view.candidates.find(p=>p.id===edit.action_id);
  if(!target)fail('指定方案不可修改，请选择仍待确认的采集方案');
  if(edit.base_version!==target.version)fail('方案版本已变化，请按最新卡片重新修改');
  const text=String(message||'').trim();
  if(!text||/```|^\s*>|^(?:日志|示例|附件内容|简历|岗位职责|原文)\s*[:：]|不要修改|别修改|不用修改|不修改|取消(?:方案|采集|修改)|^(?:对|是|好的|确认)[。！!\s]*$/m.test(text))fail('本轮没有明确的方案修改内容');
  if(!edit.subject||collectionRoleKey(edit.subject)!==collectionRoleKey(target.subject))fail('修改对象与方案岗位不一致');
  const named=view.candidates.filter(p=>text.includes(p.subject)||text.includes(p.id));
  if(named.length&&(!named.some(p=>p.id===target.id)||named.length>1))fail('本轮指向多个或不同采集方案，请明确目标');
  if(!named.length&&view.current?.id!==target.id)fail('无法唯一确定要修改的采集方案');
  if(!object(edit.changes)||!Object.keys(edit.changes).length||Object.keys(edit.changes).some(k=>!['cities','platforms','keywords','pace','target_rows'].includes(k)))fail('只支持城市、渠道、关键词、节奏和条数的局部修改');
  for(const[field,change]of Object.entries(edit.changes)){
    if(!object(change)||Object.keys(change).some(k=>!['operation','values','value','evidence'].includes(k)))fail('修改字段无效');
    if(field==='platforms'){
      if(!['replace','add','remove','all'].includes(change.operation)||Object.hasOwn(change,'value'))fail('列表修改操作无效');
      if(change.operation==='all'){
        if(change.values!==undefined&&(!Array.isArray(change.values)||change.values.length))fail('全部渠道操作不接受单独的渠道列表');
      }else if(!Array.isArray(change.values)||!change.values.length||change.values.length>Object.keys(collectionPlatforms).length||change.values.some(v=>typeof v!=='string'||!Object.hasOwn(collectionPlatforms,v)||!collectionChannelAvailable(v)))fail('渠道不在当前可选项中');
      continue;
    }
    if(typeof change.evidence!=='string'||!change.evidence.trim()||!text.includes(change.evidence))fail('修改缺少本轮原话依据');
    const e=change.evidence;
    if(['cities','platforms','keywords'].includes(field)){
      if(!['replace','add','remove','all'].includes(change.operation)||Object.hasOwn(change,'value'))fail('列表修改操作无效');
      if(change.operation==='all'){
        if(field==='keywords'||change.values?.length||!(field==='cities'?/全国|全部城市|所有城市|不限(?:城市|地点|地域)|(?:城市|地点|地域)(?:不限|放开)/:/全部(?:渠道|平台)|所有(?:渠道|平台)/).test(e))fail('没有扩大到全部范围的明确依据');
      }else if(!Array.isArray(change.values)||!change.values.length||change.values.length>100||change.values.some(v=>typeof v!=='string'||!v.trim()||v.length>60))fail('修改值必须为非空列表');
      if(field!=='platforms'&&change.operation!=='all'&&change.values.some(v=>!e.includes(v)))fail('修改值没有本轮原文依据');
      if(field==='keywords'&&!/关键词|检索词|搜索词/.test(e))fail('本轮未要求修改关键词');
      if(change.operation==='remove'&&!/去掉|移除|删|排除|不要|不采|不看/.test(e))fail('缺少移除条件的依据');
      if(change.operation==='add'&&!/增加|添加|补充|再加|加上|也要|也采/.test(e))fail('缺少增加条件的依据');
      if(change.operation==='replace'&&/去掉|移除|删除|排除/.test(e)&&!/其他|只|仅/.test(e))fail('删除条件不能当成替换范围');
      if(change.operation==='replace'&&/不要/.test(e)&&!/其他|只|仅/.test(e))fail('排除条件不能当成包含条件');
    }else{
      if(change.operation!=='replace'||Object.hasOwn(change,'values'))fail('标量修改只允许替换');
      if(field==='pace'&&(!['safe','balanced','fast'].includes(change.value)||!({safe:/保守|慢速/,balanced:/均衡/,fast:/快速/}[change.value].test(e))))fail('节奏与原话不一致');
      if(field==='target_rows'){
        const m=e.match(/(\d+(?:\.\d+)?)\s*(万)?\s*条/),n=m?Number(m[1])*(m[2]?10000:1):null;
        if(change.value===null?!/不限条数|不设.{0,6}(?:目标|上限|条数)|取消.{0,6}(?:目标|上限|条数)/.test(e):!Number.isSafeInteger(change.value)||change.value<1||change.value>100000||change.value!==n)fail('条数与原话不一致');
      }
    }
  }
  return clone({...edit,subject:target.subject});
}
export function applyCollectionDraftEdit(edit,{state,message,now,cities,platforms}){
  edit=validateCollectionDraftEdit(edit,{state,message,now});
  const plan=state.actions.find(p=>p.id===edit.action_id),args={...clone(plan.config),action:plan.action};
  delete args.collect_until_exhausted;
  for(const[field,c]of Object.entries(edit.changes)){
    if(['cities','platforms','keywords'].includes(field)){
      const allowed=field==='cities'?cities:field==='platforms'?Object.keys(platforms):null;
      if(c.operation!=='all'&&allowed&&c.values.some(v=>!allowed.includes(v)))fail('修改值不在当前支持范围');
      const values=c.operation==='all'?allowed:c.operation==='add'?[...args[field],...c.values]:c.operation==='remove'?args[field].filter(v=>!c.values.includes(v)):c.values;
      if(!values?.length)fail('修改后范围为空，请保留至少一个选项');
      args[field]=[...new Set(values)];if(field==='cities')args.city_scope=c.operation==='all'?'all':'selected';
      if(field==='keywords'&&!args.keywords.some(k=>collectionRoleKey(k).includes(collectionRoleKey(plan.subject||plan.config.keywords[0]))))fail('关键词修改不能改变原岗位主题');
    }else args[field]=c.value;
  }
  return {args,plan,editing:true,intent:{domain:true,kind:'command',subject:plan.subject||plan.config.keywords[0],allowed_actions:[plan.action],reason_code:'edit_stored_draft'}};
}

export const collectionEditContract=`采集草稿编辑能力：修改已存在且未执行的方案，保存新版本等待确认，不启动任务。根据本轮语义、明确引用及current_collection_draft确定编辑对象；多个目标同样合理时才澄清，切换话题不套用旧草稿。
渠道仅能从可选项选择，不得编造平台或代码：${JSON.stringify(Object.fromEntries(Object.entries(collectionPlatforms).filter(([key])=>collectionChannelAvailable(key))))}。
JSON结构为 {"type":"collection","operation":"edit","subject":"草稿岗位","action_id":"实际草稿id","base_version":1,"changes":{}}。changes支持cities/platforms/keywords，每项为{operation:"replace|add|remove",values:[],evidence:"本轮连续原文"}；城市或渠道解除限制可用all并省略values。replace替换整个字段，add保留原值并追加，remove仅移除选中值。pace使用replace/value=safe|balanced|fast；target_rows使用replace/value=条数或null。
action_id与base_version复制自目标草稿；除platforms外，每项须有本轮逐字evidence。platforms由模型理解并选择配置中的代码，evidence可省略，不要求原话含平台全称、简称或固定增删词。只输出明确修改的字段，岗位身份不在此能力内，不能带入无关咨询条件。
已取消或已执行卡不能编辑；过期卡可生成新待确认版本。版本只标识编辑基础，不是授权。消歧回复不得当作执行授权；edit必须带完整changes合同。`;
