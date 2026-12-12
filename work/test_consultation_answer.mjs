import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {renderConsultationAnswer,composeConsultationAnswer,answerEvidenceBrief} from './consultation-answer.mjs';
import {validateInsightResponse} from './insight-query-agent.mjs';
import {createInsightQueryAgent} from './fixture-consultation-selector.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
const evidence=[['q1','智能体/大模型应用',15.5,600],['q2','爬虫/数据采集',16,291],['q3','智能体/大模型应用',15,90],['q4','爬虫/数据采集',12.5,47]].map(([id,role,median,n],i)=>({id,role,question:role+'的薪资',metric:'salary',group:'none',filters:i<2?{}:{experience:['1-3年']},statistics:{count:n,salary_count:n,p25:median-3,median,p75:median+3,mean:median,converted_count:0},items:[],provenance:{revision:'1',prepared_at:'2026-11-25'}}));
const plan={version:2,role:'多岗位',followup:false,queries:evidence.map(({statistics,items,provenance,...q})=>q),background:['薪资和资历的关系']};
const draft=()=>({blocks:[{type:'text',text:'不能只看整体。智能体中位数为{{q1.median}}K/月，爬虫为{{q2.median}}K/月。同经验档需要另看，不能认定因果。',refs:['q1','q2']},{type:'table',refs:['q3','q4']}],covered_queries:evidence.map(e=>e.id),covered_background:[0]});
test('brief retains contrary comparison directions while limiting numeric examples; detail keeps all',()=>{
 const extra=[{...evidence[2],id:'q5',filters:{experience:['5-10年']},statistics:{...evidence[2].statistics,median:8,salary_count:10}},{...evidence[3],id:'q6',filters:{experience:['5-10年']},statistics:{...evidence[3].statistics,median:20,salary_count:10}}];
 const brief=answerEvidenceBrief([...evidence,...extra]);
 assert.equal(brief.query_results.length,4);assert.equal(brief.salary_comparisons.length,3);
 assert.match(brief.salary_comparisons[2].conclusion,/爬虫/);assert.equal(brief.query_results[0].statistics.salary_count,undefined);
 assert.equal(answerEvidenceBrief([...evidence,...extra],true).query_results.length,6);
});
test('answer-first prose resolves exact numerical evidence and selected table retains all stored evidence',()=>{
 const blocks=renderConsultationAnswer(draft(),{plan,evidence});
 assert.match(blocks[0].text,/15.5K\/月/);assert.equal(blocks[1].table_selection,true);
 assert.deepEqual(blocks[1].refs,['q3','q4']);validateInsightResponse({blocks,evidence});
 assert.equal(blocks.length,2);assert.ok(!blocks.some(b=>b.type==='metrics'));
});
test('reject ungrounded numbers, missing scopes, invalid references and leaked task headings',()=>{
 for(const text of ['样本只有1条','### 第一项问题\n答案','{{q9.mean}}','{{q1.missing}}','salary_comparisons']){
  const v=draft();v.blocks[0].text=text;assert.throws(()=>renderConsultationAnswer(v,{plan,evidence}));
 }
 const v=draft();v.blocks[1].refs=['q1','q3'];assert.throws(()=>renderConsultationAnswer(v,{plan,evidence}),/遗漏相同范围/);
 const reordered=draft();reordered.blocks.reverse();assert.throws(()=>renderConsultationAnswer(reordered,{plan,evidence}),/正文结论/);
});
test('one formatting repair is bounded and both model calls are metered',async()=>{
 let calls=0;const requests=[],sent=[];
 const result=await composeConsultationAnswer({message:'比较薪资',plan,evidence,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'},requests,fetcher:async(_url,options)=>{sent.push(JSON.parse(options.body));calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:calls===1?'invalid':JSON.stringify(draft())}}],usage:{prompt_tokens:10,completion_tokens:5}});}});
 assert.equal(calls,2);assert.equal(requests.length,2);assert.ok(requests.every(r=>r.prompt_tokens===10));assert.equal(result.length,2);
 assert.equal(sent[1].messages.at(-2).role,'assistant');assert.equal(sent[1].messages.at(-2).content,'invalid');assert.match(sent[1].messages.at(-1).content,/每个text块内部都有refs/);
});

test('composition receives requested targets separately from a shared classified cohort',async()=>{
 let context;
 const rows=[{...evidence[0],requested_role:'用户称呼甲',role:'共同统计方向',provenance:{generation:'same'}},{...evidence[1],requested_role:'用户称呼乙',role:'共同统计方向',provenance:{generation:'same'}}];
 await composeConsultationAnswer({message:'两个称呼的关系',plan:{...plan,queries:rows,background:[]},evidence:rows,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'},requests:[],fetcher:async(_url,args)=>{context=JSON.parse(JSON.parse(args.body).messages[1].content);return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({blocks:[{type:'text',text:'共同统计方向不证明概念完全相同。',refs:['q1','q2']}]})}}],usage:{prompt_tokens:1,completion_tokens:1}});}});
 assert.deepEqual(context.query_scopes.map(s=>[s.requested_role,s.classified_role,s.generation]),[['用户称呼甲','共同统计方向','same'],['用户称呼乙','共同统计方向','same']]);
});

test('quartile names are statistical labels while their numeric values still require evidence',()=>{
 const value={blocks:[{type:'text',text:'25分位（P25）为{{q1.p25}}K，75分位（P75）为{{q1.p75}}K。',refs:['q1']}]};
 assert.match(renderConsultationAnswer(value,{plan,evidence})[0].text,/12.5K/);
 value.blocks[0].text='25分位（P25）为12.5K。';
 assert.throws(()=>renderConsultationAnswer(value,{plan,evidence}),/数值必须引用/);
});

test('answer repair identifies total text length and the exact invalid numerical reference',()=>{
 assert.throws(()=>renderConsultationAnswer({blocks:[{type:'text',text:'文'.repeat(710),refs:[]}]},{plan,evidence}),/当前共710字符.*压缩至500/);
 assert.throws(()=>renderConsultationAnswer({blocks:[{type:'text',text:'依据{{q1}}',refs:['q1']}]},{plan,evidence}),/数字引用不存在或没有有效样本：q1/);
 assert.throws(()=>renderConsultationAnswer({blocks:[{type:'text',text:'{{q1.nonexistent}}',refs:['q1']}]},{plan,evidence}),/q1.nonexistent/);
});

test('explicit statistics paths resolve the same verified value as shorthand, invalid values still fail',()=>{
 const value={blocks:[{type:'text',text:'{{q1.statistics.median}}K，{{q1.median}}K',refs:['q1']}]};
 assert.equal(renderConsultationAnswer(value,{plan,evidence})[0].text,'15.5K，15.5K');
 value.blocks[0].text='{{q1.statistics.nonexistent}}';
 assert.throws(()=>renderConsultationAnswer(value,{plan,evidence}),/q1.statistics.nonexistent/);
});
test('live orchestration uses composed blocks instead of appending every query heading and chart',async()=>{
 const root='E:/Codex/temp/20261125-consultation-answer';await fs.mkdir(root,{recursive:true});
 const repository=createAssistantSessionStore(await fs.mkdtemp(root+'/case-'),{protect:async(_op,text)=>text});
 const agent=createInsightQueryAgent({repository,store:{readiness:async()=>({status:'ready',publication:{}}),query:async p=>[evidence.find(e=>e.id===p.queries[0].id)]},workspace:{},collection:{},getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'}),fetcher:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(draft())}}],usage:{prompt_tokens:10,completion_tokens:5}})});
 const turn=await agent.run({message:'薪资是因为资历不一样吗'},{route:'career',plan});
 assert.equal(turn.result.answer_style,'consultation-concise-v1');assert.equal(turn.blocks.length,2);assert.equal(turn.result.evidence.length,4);
 assert.ok(turn.result.coverage.every(c=>c.status==='answered'));assert.doesNotMatch(turn.answer,/的薪资/);
});
