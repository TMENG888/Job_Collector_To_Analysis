import {isKeywordMetric,wantsKeywordCloud} from './insight-keyword-presentation.mjs';
import {validateTableBlock} from './insight-markdown-tables.mjs';
import {scopedCompanyChart} from '../job_collector_ui/public/insight-company-title.js';
import {validateSalaryRangeChart} from './insight-salary-series.mjs';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {runInsightGraph} from './insight-query-graph.mjs';
import {redactPersonalInfo,modelAvailability} from './job_decision_assistant.mjs';
import {assistantUsage} from './model_usage.mjs';
import {readModelReply} from './assistant_model_stream.mjs';
import {reviseConversation,conversationSnapshot} from './assistant_message_revision.mjs';
import {candidateSearchTerms} from './job_assistant_candidates.mjs';
import {CLASSIFIER_SAMPLE_COUNT,MINIMUM_SUSPECTED_POSITIVES} from './insight-sampling.mjs';
import {redactClassifierText} from './insight-classifier-input.mjs';

export function trainingRecallGroups(role){
  const seeds=candidateSearchTerms([role.replace(/(?:工程师|岗位|方向)$/,'').trim()]);
  if(/浏览器.*(?:智能体|agent)|browser[\s-]*(?:use|agent)/i.test(role))return [
    ['浏览器','browser','playwright','puppeteer','selenium','computer use'],
    ['智能体','agent','大模型','llm','人工智能','生成式ai']
  ];
  return [seeds];
}
export function trainingPool(database,role){
  const db=new DatabaseSync(database,{readOnly:true});
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000');
    db.function('training_body_fingerprint',{deterministic:true},body=>redactClassifierText(body).replace(/\s+/g,'').toLowerCase());
    const fingerprint="training_body_fingerprint(json_extract(raw,'$.job_description'))";
    const row=db.prepare(`SELECT COUNT(DISTINCT ${fingerprint}) AS usable FROM jobs j WHERE length(json_extract(raw,'$.job_description')) BETWEEN 80 AND 9000 AND length(json_extract(raw,'$.job_name'))>0 AND EXISTS(SELECT 1 FROM memberships m JOIN tasks t ON t.task_id=m.task_id WHERE m.job_key=j.job_key AND t.archived=0)`).get();
    return {...row,candidates:null,minimum:CLASSIFIER_SAMPLE_COUNT,candidateMinimum:MINIMUM_SUSPECTED_POSITIVES,fields:['job_description.skills','job_description.tasks'],sufficient:false,canPrepare:row.usable>=CLASSIFIER_SAMPLE_COUNT,requiresSemanticRecall:true,titleUsed:false,basis:'当前只核对可用去重正文；疑似正例尚未评估。确认后由DeepSeek描述目标技能职责，与UIE原文双路向量召回，使用已验证综合阈值；至少143条候选才标注，至少125条标注正例才训练。'};
  }finally{db.close();}
}
const fmt=n=>Number(n).toLocaleString('zh-CN',{maximumFractionDigits:2});
export function evidenceBlocks(evidence){
  return evidence.flatMap(e=>{
    const s=e.statistics,scope=Object.entries(e.filters).flatMap(([,v])=>v).join('、')||'全国',head=`${e.role} · ${scope}`;
    const prepared=Date.parse(e.provenance?.prepared_at),asOf=Number.isFinite(prepared)?new Date(prepared).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'';
    let text=`### ${e.question}\n\n${head}，该快照已纳入 ${fmt(s.count)} 条岗位。${asOf?`数据截至 ${asOf}。`:''}`;
    if(e.metric==='salary')text+=s.salary_count?`有效薪资 ${fmt(s.salary_count)} 条，${s.salary_count<5?`平均月薪 ${fmt(s.mean)}K${s.salary_count===1?'（单条样本）':''}`:`月薪中位数 ${fmt(s.median)}K，P25–P75 为 ${fmt(s.p25)}–${fmt(s.p75)}K`}。其中 ${s.converted_count} 条由日薪折算。`:'当前范围没有可用薪资，不能据此推断薪酬。';
    if(e.metric==='companies')text+='下图按发布岗位数量排名，不代表招聘人数。';
    if(['skills','tasks'].includes(e.metric))text+=`已提取标签 ${fmt(s.tagged_count||0)} 条；词频按带原文证据的岗位数统计，同一岗位同一词只计一次，未标注岗位不视为没有要求。`;
    const proseItems=e.keyword_result?.items||e.items;
    if(proseItems.length)text+=`${e.keyword_search?.terms?.length?'本次检索命中':'本次返回的关键词包括'}${proseItems.slice(0,3).map(i=>`${i.name}（${fmt(i.count)}条）`).join('、')}。`;
    if(e.keyword_result?.unmatched_terms?.length)text+=`已提取词表未命中：${e.keyword_result.unmatched_terms.join('、')}；不能据此断言原始JD没有这些要求。`;
    if(e.keyword_result?.has_more)text+='当前返回的是词表的一部分，并非完整清单。';
    if(!s.count)text+='该范围尚无纳入样本，不代表市场上没有这个岗位。';
    const blocks=[{type:'text',text,ref:e.id}];
    if(e.metric==='salary'&&s.salary_count)blocks.push({type:'metrics',ref:e.id,title:'招聘月薪',unit:'K/月',values:s.salary_count<5?[{name:s.salary_count===1?'样本月薪':'平均月薪',value:s.mean}]:[{name:'P25',value:s.p25},{name:'中位数',value:s.median},{name:'P75',value:s.p75}]});
    else if(e.items.length)blocks.push({type:'chart',ref:e.id,view:e.metric==='distribution'&&e.group==='province'?'province_map':['skills','tasks'].includes(e.metric)?'wordcloud':'bars',title:e.metric==='companies'?'发布岗位最多的公司 · Top 10':e.metric==='skills'?head+' · 技能关键词':e.metric==='tasks'?head+' · 职责关键词':`${({province:'省份',city:'城市',education:'学历',experience:'经验',company_size:'公司规模',employment_type:'用工类型',platform:'平台'})[e.group]}分布`,items:e.items,total:['skills','tasks'].includes(e.metric)?s.tagged_count||0:s.count,unit:'条'});
    blocks.push({type:'provenance',ref:e.id,text:`样本 ${s.count} 条 · 数据版本 ${e.provenance.revision} · 准备时间 ${e.provenance.prepared_at}。${e.notice}`});return blocks.filter(block=>block.type!=='chart'||!isKeywordMetric(e)||wantsKeywordCloud(e)).map(block=>scopedCompanyChart(block,[e]));
  });
}
export function validateInsightResponse(response){
  if(!response||!Array.isArray(response.blocks)||response.blocks.length>150)throw Error('图文回答格式无效');
  const refs=new Map((response.evidence||[]).map(e=>[e.id,e]));
  for(const b of response.blocks){if(b.table_id)validateTableBlock(b,response.evidence||[]);if(!['text','chart','metrics','provenance','salary_chart'].includes(b.type))throw Error('不支持的回答组件');if(b.ref&&!refs.has(b.ref))throw Error('图表缺少数据依据');
    if(b.type==='salary_chart')validateSalaryRangeChart(b,response.evidence||[]);
    if(b.type==='chart'&&JSON.stringify(b.items)!==JSON.stringify(refs.get(b.ref)?.items))throw Error('图表数值与查询结果不一致');
    if(b.type==='chart'&&isKeywordMetric(refs.get(b.ref))&&!wantsKeywordCloud(refs.get(b.ref)))throw Error('本项查询未选择词云展示');
    if(b.type==='metrics'){const e=refs.get(b.ref),expected=evidenceBlocks([e]).find(x=>x.type==='metrics');if(!expected||JSON.stringify(b.values)!==JSON.stringify(expected.values))throw Error('指标数值与查询结果不一致');}
  }
  return response;
}
export {createTaskQueryAgent as createInsightQueryAgent} from './insight-task-agent.mjs';
