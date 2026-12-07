import {entryId,turnDomain} from './assistant_context.mjs';

const names={consultation:'岗位查询',matching:'简历处理与匹配',training:'分类器训练',other:'其他咨询／操作'};
export const usageIntentContract=`usage: {"type":"usage","scope":"latest|conversation","categories":["consultation|matching|training|other"]}。只读当前会话中已经发生的模型Token及操作费用，不查询岗位薪资、供应商报价或未来费用。不需要岗位或任务ID，不能指定其他会话。
scope=latest读取所选类别各自最近一次记录，conversation汇总本会话记录；categories限制操作类别，空数组表示不限制。matching包括简历处理、画像更新、岗位匹配与评估；consultation包括岗位市场和面经查询；training为分类器训练；other为其他操作。选择范围依照实际问题，不能把历史费用查询变成任务状态或薪资查询。`;

export function validateUsageQuery(value={scope:'conversation',categories:[]}){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['scope','categories'].includes(k))||!['latest','conversation'].includes(value.scope)||!Array.isArray(value.categories)||value.categories.length>4||new Set(value.categories).size!==value.categories.length||value.categories.some(c=>!Object.hasOwn(names,c)))throw Error('invalid_usage_query');
  return {scope:value.scope,categories:[...value.categories]};
}
const stamp=value=>typeof value==='number'?value:Date.parse(value)||0;
function amount(u){
  const integer=n=>Number.isSafeInteger(n)&&n>=0;
  const input=integer(u?.input)?u.input:null,output=integer(u?.output)?u.output:null;
  const known=typeof u?.estimate==='number'&&Number.isFinite(u.estimate)&&u.estimate>=0?u.estimate:0;
  const unknown=Number(u?.unknown||0)+(input===null||output===null?1:0);
  const unpriced=Number(u?.unpriced||0)+(u?.estimate==null?1:0);
  return {input,output,known,unknown,unpriced,inFlight:!!u?.inFlight};
}
function combine(parts){
  if(!parts.length)return amount(null);
  return {input:parts.every(p=>p.input!==null)?parts.reduce((s,p)=>s+p.input,0):null,output:parts.every(p=>p.output!==null)?parts.reduce((s,p)=>s+p.output,0):null,known:parts.reduce((s,p)=>s+p.known,0),unknown:parts.reduce((s,p)=>s+p.unknown,0),unpriced:parts.reduce((s,p)=>s+p.unpriced,0),inFlight:parts.some(p=>p.inFlight)};
}
const matchingOps=new Set(['matching','assessment','resume_matching','cancel_matching']);
const trainingOps=new Set(['training','resume_training','cancel_training']);
const terminal=new Set(['completed','failed','cancelled','interrupted','rejected','paused','data_failed']);
const safe=s=>String(s||'').replace(/[|\r\n]/g,' ').slice(0,100);

// Read persisted usage only. Never invoke matching, training or a billing model.
export async function queryConversationUsage({record,repository,matching,training,query}){
  query=validateUsageQuery(query);
  const rows=[...(record.turns||[])],seen=new Set(rows.map(entryId));let unavailableArchives=0;
  for(const id of record.archiveIds||[])if(!seen.has(id)){
    try{rows.push(await repository.readTurn(record.id,id));seen.add(id);}catch{unavailableArchives++;}
  }
  rows.sort((a,b)=>stamp(a.at)-stamp(b.at));
  const actions=new Map();
  for(const row of rows)for(const a of [row.turn?.result?.action,...(row.turn?.result?.additionalActions||[])].filter(Boolean))actions.set(a.id,{...actions.get(a.id),...a});
  for(const a of record.state?.workspace?.actions||[])actions.set(a.id,{...actions.get(a.id),...a});
  const tasks=new Map();
  function task(category,id,role,at){if(!id)return;const key=category+':'+id;const t=tasks.get(key)||{key,category,id,role,at:stamp(at),parts:[],refs:[]};tasks.set(key,t);return t;}
  for(const a of actions.values()){
    const category=matchingOps.has(a.operation)?'matching':trainingOps.has(a.operation)?'training':null;
    if(category)task(category,a.jobId||a.receipt?.id,a.role,a.createdAt);
  }
  const w=record.state?.workspace||{};
  for(const a of w.artifacts||[])if(['matching','training'].includes(a.kind))task(a.kind,a.kind==='matching'?a.matchingId:a.jobId,a.role,a.createdAt);
  for(const [role,t] of Object.entries(w.matchingTargets||{}))task('matching',t.id,role,0);
  task('matching',w.matchingId,w.matchingRole,0);
  const items=[];
  for(const row of rows){
    const t=row.turn||{},r=t.result||{};
    // Prior usage requests count only in whole-conversation totals, not as job queries.
    const category=r.operation==='usage'?'other':['profile_plan','matching_diagnosis','career_plan'].includes(r.operation)?'matching':turnDomain(row)==='consultation'?'consultation':matchingOps.has(r.action?.operation)?'matching':trainingOps.has(r.action?.operation)?'training':'other';
    if(!t.usage&&!(category==='consultation'&&(t.execution==='langgraph'||t.model_run||r.evidence?.length)))continue;
    const parts=[amount(t.usage)],a=actions.get(r.action?.id),target=a&&(matchingOps.has(a.operation)||trainingOps.has(a.operation))?tasks.get(category+':'+(a.jobId||a.receipt?.id)):null;
    if(target){target.parts.push(...parts);target.refs.push(entryId(row));}
    else items.push({key:'turn:'+entryId(row),category,at:stamp(row.at),label:r.operation==='usage'?'费用查询':names[category],role:'',status:r.status||'ready',parts,refs:[entryId(row)]});
  }
  let runs=[],jobs=[];
  const matchingIds=[...tasks.values()].filter(t=>t.category==='matching').map(t=>t.id),trainingIds=[...tasks.values()].filter(t=>t.category==='training').map(t=>t.id);
  if(matchingIds.length)try{runs=matching.usageRecords?await matching.usageRecords(matchingIds):(await matching.status()).runs||[];}catch{}
  if(trainingIds.length)try{jobs=training.usageRecords?await training.usageRecords(trainingIds):(await training.list()).jobs||[];}catch{}
  for(const t of tasks.values()){
    const run=(t.category==='matching'?runs:jobs).find(r=>r.id===t.id);
    t.at=stamp(run?.createdAt)||t.at;t.role=run?.role||t.role;t.status=run?.status||'unavailable';
    t.label=t.category==='matching'?(run?.parentId?'简历补充与重新匹配':'简历匹配'):'分类器训练';
    // usage is cumulative for this unique run; never add operationUsage again.
    if(t.category==='matching')t.parts.push(amount(run?.usage||run?.operationUsage));
    else{const parts=[run?.schemaUsage,run?.semanticUsage,run?.labelUsage].filter(Boolean);t.parts.push(...(parts.length?parts.map(amount):[amount(null)]));}
    items.push(t);
  }
  let selected=items.filter(i=>!query.categories.length||query.categories.includes(i.category));
  if(query.scope==='latest'){
    const categories=query.categories.length?query.categories:[selected.sort((a,b)=>b.at-a.at)[0]?.category].filter(Boolean);
    selected=categories.flatMap(c=>{const found=selected.filter(i=>i.category===c).sort((a,b)=>b.at-a.at);return found.slice(0,1);});
  }
  selected=selected.sort((a,b)=>a.at-b.at).map(i=>({...i,usage:combine(i.parts)}));
  const missing=query.categories.filter(c=>!selected.some(i=>i.category===c));
  const money=u=>u.unknown||u.unpriced?`未完整记录（已记录 ¥${u.known.toFixed(6)}）`:`¥${u.known.toFixed(6)}`;
  const number=n=>n===null?'未完整记录':n.toLocaleString('zh-CN');
  const totals=combine(selected.map(i=>i.usage));
  const displayed=query.scope==='conversation'?Object.keys(names).flatMap(c=>{const group=selected.filter(i=>i.category===c);return group.length?[{label:names[c]+`（${group.length}项）`,usage:combine(group.map(i=>i.usage))}]:[]}):selected.map(i=>({label:i.label+(i.role?' · '+safe(i.role):''),usage:i.usage}));
  const lines=displayed.length?[
    query.scope==='latest'?'按本会话最近的对应操作记录：':'按本会话已保存的操作记录汇总：',
    ['| 操作 | 输入 Token | 输出 Token | 估算费用 |','|---|---:|---:|---:|',...displayed.map(i=>`| ${i.label} | ${number(i.usage.input)} | ${number(i.usage.output)} | ${money(i.usage)} |`)].join('\n'),
    `合计：${money(totals)}。`
  ]:['本会话没有找到对应的操作用量记录，无法报告费用。'];
  if(missing.length)lines.push('未找到记录：'+missing.map(c=>names[c]).join('、')+'；不按零费用计算。');
  if(selected.some(i=>i.id&&!terminal.has(i.status)||i.usage.inFlight))lines.push('含尚未完成或状态不可用的任务，金额仅为当前已记录用量，后续可能更新。');
  lines.push('金额按记录中的配置单价估算，并非平台账单。包含对应意图识别及已发生的任务用量；同一任务累计只计一次。本次费用查询自身的消耗另见本条回答下方。');
  if(unavailableArchives||record.auditIds?.length)lines.push(`范围限制：${unavailableArchives?'部分历史记录无法读取；':''}${record.auditIds?.length?'不含编辑后移除的会话分支；':''}合计仅代表上述可读取记录。`);
  return {status:missing.length||selected.some(i=>i.usage.unknown||i.usage.unpriced)||unavailableArchives?'partial':'ready',mode:'workspace',operation:'usage',message:lines.join('\n\n'),sources:[],usage_report:{scope:query.scope,categories:query.categories,items:selected.map(({parts,...i})=>i),totals:selected.length?totals:null,missing,unavailableArchives}};
}
