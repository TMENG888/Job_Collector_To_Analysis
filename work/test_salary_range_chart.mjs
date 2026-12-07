import test from 'node:test';
import assert from 'node:assert/strict';
import {salaryExperienceSeries,salaryRangeCharts,attachSalaryRangeCharts,SALARY_SERIES_VERSION} from './insight-salary-series.mjs';
import {summarizeQuery} from './insight-query-store.mjs';
import {validateInsightResponse} from './insight-query-agent.mjs';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {beginUserTask,rememberTaskEvidence,reusableTaskEvidence} from './assistant_user_tasks.mjs';
import {renderConsultationAnswer} from './consultation-answer.mjs';
const pub={id:'g',role:'甲',version:'v',rules_hash:'r',revision:1};
const q={id:'q1',role:'甲',question:'薪资',metric:'salary',group:'none',filters:{}};
const rows=[...Array.from({length:5},(_,i)=>({salaryUsable:true,salary:10+i*5,experience_group:'1-3年',converted:i===0})),{salaryUsable:true,salary:100,experience_group:'经验不限'},{salaryUsable:true,salary:200,experience_group:'未明确'},{salaryUsable:true,salary:8,experience_group:'3-5年'},{salaryUsable:false,salary:10000,experience_group:'1-3年'}];
const evidence=()=>summarizeQuery(rows,q,pub);
test('per-experience quartiles use only usable salaries, preserve small/unknown groups and missing values',()=>{
 const series=salaryExperienceSeries(rows);assert.equal(series.version,SALARY_SERIES_VERSION);
 const p=series.points.find(p=>p.name==='1-3年');assert.deepEqual([p.count,p.salary_count,p.p25,p.median,p.p75,p.converted_count],[6,5,15,20,25,1]);
 assert.equal(series.points.find(p=>p.name==='3-5年').median,null);assert.equal(series.points.find(p=>p.name==='5-10年').salary_count,0);
 assert.equal(series.points.find(p=>p.name==='经验不限').mean,100);assert.equal(series.points.find(p=>p.name==='未明确').mean,200);
 assert.equal(series.points.reduce((n,p)=>n+p.salary_count,0),8);
});
test('general salary defaults to role axis; explicit experience selection is validated and preserved',()=>{
 const e=evidence();assert.equal(e.salary_axis,'roles');assert.equal(salaryRangeCharts([e])[0].axis,'roles');
 const p=validateQueryPlan({version:2,role:'甲',followup:false,background:[],queries:[{...q,salary_axis:'experience'}]});assert.equal(p.queries[0].salary_axis,'experience');
 assert.equal(salaryRangeCharts([summarizeQuery(rows,p.queries[0],pub)])[0].axis,'experience');
 assert.throws(()=>validateQueryPlan({...p,queries:[{...q,salary_axis:'date'}]}));
 assert.throws(()=>validateQueryPlan({...p,queries:[{...q,metric:'tasks',salary_axis:'experience'}]}));
});
test('focused experience and graduate queries stay text, while comparable roles form one chart',()=>{
 const a=evidence(),b={...a,id:'q2',role:'乙'};
 assert.equal(salaryRangeCharts([a,b]).length,1);assert.equal(salaryRangeCharts([a,b])[0].series.length,2);
 for(const filters of [{experience:['1-3年']},{employment_type:['应届']}])assert.equal(salaryRangeCharts([{...a,filters}]).length,0);
 assert.equal(salaryRangeCharts([a,{...b,filters:{city:['上海']}}]).length,2);
 assert.equal(salaryRangeCharts([a,{...b,exclude_filters:{city:['广州']}}]).length,2);
 assert.equal(salaryRangeCharts([{...a,statistics:{...a.statistics,salary_count:0}}]).length,0);
});
test('charts replace duplicate table/metrics and all values are validated against evidence',()=>{
 const e=evidence(),blocks=attachSalaryRangeCharts([{type:'text',text:'解释',refs:['q1']},{type:'text',table_id:'salary',refs:['q1']},{type:'metrics',ref:'q1'}],[e]);
 assert.equal(blocks.length,2);assert.equal(attachSalaryRangeCharts(blocks,[e]).length,2);validateInsightResponse({blocks,evidence:[e]});
 const bad=structuredClone(blocks);bad[1].series[0].points[1].median=999;assert.throws(()=>validateInsightResponse({blocks:bad,evidence:[e]}),/不一致/);
 const answer=renderConsultationAnswer({blocks:[{type:'text',text:'中位数为{{q1.experience.1-3年.median}}K。',refs:['q1']}]},{plan:{},evidence:[e]});assert.equal(answer[0].text,'中位数为20K。');
});
test('legacy broad salary evidence is re-queried and axis changes reuse valid data with new display choice',()=>{
 const state={},run=beginUserTask(state,{message:'薪资',queries:[q]}),e=evidence();rememberTaskEvidence(state,run,[e],'t');
 assert.equal(reusableTaskEvidence(state,{...q,salary_axis:'experience'},pub).salary_axis,'experience');
 for(const saved of Object.values(state.taskEvidence))delete saved.evidence.salary_experience;
 assert.equal(reusableTaskEvidence(state,q,pub),null);
});
test('literal user experience and IQR definition are allowed without accepting ungrounded salaries or percentages',()=>{
 const e=evidence(),render=text=>renderConsultationAnswer({blocks:[{type:'text',text,refs:['q1']}]},{plan:{},evidence:[e],message:'2年工作经历的数据分析岗位薪资'});
 assert(render('用户所说的2年经验按所在经验档查询；P25–P75覆盖中间50%样本。'));
 assert.throws(()=>render('有3年经验。'),/数值必须引用/);
 assert.throws(()=>render('平均薪资2K。'),/数值必须引用/);
 assert.throws(()=>render('50%岗位符合要求。'),/数值必须引用/);
});
