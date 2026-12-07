const fmt=n=>Number.isFinite(n)?Number(n).toLocaleString('zh-CN',{maximumFractionDigits:2}):'—';
const cell=s=>String(s??'').replaceAll('|','&#124;').replace(/[\r\n]+/g,' ').replace(/[<>]/g,c=>c==='<'?'&lt;':'&gt;');
const scope=e=>Object.values(e.filters||{}).flat().join('、')||'全国';
const markdown=(header,rows)=>[header,header.map(()=> '---'),...rows].map(row=>'| '+row.map(cell).join(' | ')+' |').join('\n');
export function metricTables(evidence){
  const tables=[];
  for(const metric of ['salary','count']){
    const entries=evidence.filter(e=>e.metric===metric);if(entries.length<2)continue;
    // Keep identical scopes adjacent so comparing roles does not require jumping down the page.
    const scopes=[...new Set(entries.map(scope))];entries.sort((a,b)=>scopes.indexOf(scope(a))-scopes.indexOf(scope(b)));
    const header=metric==='salary'?['岗位','范围','有效薪资样本','P25','中位数','P75','均值（不足5条）']:['岗位','范围','岗位数'];
    const rows=entries.map(e=>{const s=e.statistics;return metric==='salary'?[e.role,scope(e),String(s.salary_count),fmt(s.p25),fmt(s.median),fmt(s.p75),s.salary_count>0&&s.salary_count<5?fmt(s.mean)+(s.salary_count===1?'（单条）':''):'—']:[e.role,scope(e),String(s.count)];});
    const notes=metric==='salary'?'单位：K/月。— 表示不适用或无有效样本；不足5条展示均值，单条使用自身薪资。日薪按21.75天折算。':'';
    tables.push({id:metric,title:metric==='salary'?'薪资对比':'岗位数量对比',refs:entries.map(e=>e.id),header,rows,markdown:markdown(header,rows),notes});
  }
  return tables;
}
function matrix(value){
  const lines=String(value||'').trim().split(/\r?\n/).filter(l=>l.trim());
  if(lines.length<2||lines.some(l=>!/^\s*\|.*\|\s*$/.test(l)))return null;
  const rows=lines.map(l=>l.trim().slice(1,-1).split('|').map(c=>c.trim()));
  if(!rows[1].every(c=>/^:?-{3,}:?$/.test(c)))return null;
  return [rows[0],...rows.slice(2)];
}
export function checkedTableBlocks(tables,modelTables=[]){
  return tables.map(table=>{
    const proposals=modelTables.filter(t=>t?.id===table.id),proposal=proposals.length===1?proposals[0]:null;
    const valid=proposal&&JSON.stringify(matrix(proposal.markdown))===JSON.stringify(matrix(table.markdown));
    return {type:'text',table_id:table.id,refs:table.refs,table_verified:true,table_source:valid?'model':'verified_fallback',text:`### ${table.title}\n\n${valid?proposal.markdown.trim():table.markdown}${table.notes?'\n\n'+table.notes:''}`};
  });
}
export function validateTableBlock(block,evidence){
  if(block.table_selection&&(!Array.isArray(block.refs)||block.refs.some(id=>!evidence.some(e=>e.id===id))))throw Error('汇总表缺少数据依据');
  const selected=block.table_selection?block.refs.map(id=>evidence.find(e=>e.id===id)):evidence;
  const expected=checkedTableBlocks(metricTables(selected)).find(t=>t.table_id===block.table_id);
  if(!expected||JSON.stringify(block.refs)!==JSON.stringify(expected.refs))throw Error('汇总表缺少数据依据');
  const tableText=block.text.split('\n').filter(l=>/^\s*\|/.test(l)).join('\n');
  const expectedText=expected.text.split('\n').filter(l=>/^\s*\|/.test(l)).join('\n');
  if(JSON.stringify(matrix(tableText))!==JSON.stringify(matrix(expectedText)))throw Error('汇总表数值与查询结果不一致');
}
