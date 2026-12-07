import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {normalizeEmployment,experienceGroup,employmentTags,canonicalExperienceFilter} from '../job_collector_ui/public/job-dimensions.js';
import {normalizeJobFields,PROCESSING_HASH} from './job_processing_rules.mjs';
import {queryFacts} from './insight-query-hadoop.mjs';
import {openQueryDatabase,queryFilterSql,summarizeQuery,readPublishedCandidates} from './insight-query-store.mjs';
import {filterInsightCohort,insightFilterOptions} from '../job_collector_ui/public/insight-groups.js';
import {filterAssistantJobs} from './job_decision_assistant.mjs';
import {matchingFilteredJobs,normalizeMatchingFilters} from './matching_diagnosis.mjs';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {materializeRole} from './insight-query-worker.mjs';
const rows=[
 {platform:'测试',job_id:'a',job_name:'爬虫工程师',experience:'1年以内',employment_type:'全职',city:'深圳',salary:'10-20K/月'},
 {platform:'测试',job_id:'b',job_name:'智能体工程师',experience:'在校生/应届生',employment_type:'全职',city:'深圳',salary:'20-30K/月'},
 {platform:'测试',job_id:'c',job_name:'实习生',experience:'不限',employment_type:'实习',city:'深圳',salary:'30-40K/月'},
 {platform:'测试',job_id:'d',job_name:'应届实习生',experience:'1-3年',employment_type:'实习',city:'广州',salary:'40-50K/月'},
].map(r=>({...r,job_description:'负责岗位系统的设计、开发、测试及维护工作。'}));
test('experience and audience are independent, old merged filters rejected',()=>{
 for(const [raw,expected] of [['在校生/应届生','未明确'],['应届生','未明确'],['1年以内','1年以内'],['1年之内','1年以内'],['6个月','1年以内'],['0-1年','1年以内'],['1-3年','1-3年'],['3-5年','3-5年'],['5-10年','5-10年'],['10年以上','10年以上'],['不限','经验不限'],['','未明确']])assert.equal(experienceGroup(raw),expected,raw);
 assert.throws(()=>canonicalExperienceFilter('在校/应届'));assert.throws(()=>normalizeMatchingFilters({},{experience:['应届']}));
 const p=validateQueryPlan({version:2,role:'爬虫',followup:false,queries:[{id:'q1',role:'爬虫',question:'深圳实习或应届工资多少',metric:'salary',group:'none',filters:{city:['深圳'],employment_type:['实习','应届']}}],background:[]});assert.deepEqual(p.queries[0].filters.employment_type,['实习','应届']);
});
test('positive tags coexist; pay, student status and historical internships are not employment type',()=>{
 const expected=[['全职'],['全职','应届'],['实习'],['实习','应届']];rows.forEach((r,i)=>assert.deepEqual(normalizeEmployment(r).employment_tags,expected[i]));
 for(const r of [{salary:'200元/天'},{employment_type:'日结'},{employment_type:'社会招聘'},{experience:'在校生'},{experience:'1年以内'},{job_description:'有实习经验优先，负责指导实习生完成任务'}])assert.deepEqual(normalizeEmployment(r).employment_tags,['未明确'],JSON.stringify(r));
 assert.deepEqual(normalizeEmployment({employment_type:'校园招聘'}).employment_tags,['应届']);
 assert.deepEqual(normalizeEmployment({job_name:'数据分析实习生',job_description:'不接受应届生'}).employment_tags,['实习']);
 assert.deepEqual(normalizeEmployment({employment_type:'全职',job_description:'不接受实习生；接受应届生'}).employment_tags,['全职','应届']);
 assert.deepEqual(normalizeEmployment({employment_type:'实习',job_description:'不接受实习生'}).employment_tags,['未明确']);
});
test('raw fields untouched, evidence continuous, frontend and matching use OR within AND',()=>{
 const before=structuredClone(rows),facts=rows.map(queryFacts);assert.deepEqual(rows,before);
 rows.forEach((r,i)=>{const norm=normalizeJobFields(r);assert.equal(norm.fields.experience_raw,r.experience);assert.equal(norm.fields.employment_type_raw,r.employment_type);for(const e of norm.fields.employment_evidence)assert(String(r[e.source_field]).includes(e.quote));});
 const filters={city:['深圳'],employment_type:['实习','应届']};assert.equal(matchingFilteredJobs(facts,filters).length,2);assert.equal(filterInsightCohort(facts,{employment_type:['实习','应届']}).length,3);assert.equal(filterAssistantJobs(facts,{city:'深圳',employment_type:['实习','应届']}).length,2);
 assert.equal(insightFilterOptions(facts,{},'employment_type').find(v=>v.value==='应届').count,2);
 const summary=summarizeQuery(facts,{id:'q',metric:'distribution',group:'employment_type',filters:{}},{role:'岗位'});assert.equal(summary.statistics.count,4);assert.equal(summary.items.reduce((n,v)=>n+v.count,0),6);
});
test('SQL OR returns distinct jobs; rules-only migration reuses classifiers, adds versions and preserves old facts',async()=>{
 const root='E:/Codex/temp/20261126-job-dimensions/'+randomUUID();await fs.mkdir(root,{recursive:true});const sourceFile=root+'/source.sqlite',targetFile=root+'/queries.sqlite',source=new DatabaseSync(sourceFile),target=openQueryDatabase(targetFile);
 try{
 source.exec("CREATE TABLE jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT); CREATE TABLE metadata(key TEXT,value TEXT);INSERT INTO metadata VALUES('revision','1');CREATE TABLE tasks(task_id TEXT,archived INTEGER);INSERT INTO tasks VALUES('t',0);CREATE TABLE memberships(task_id TEXT,job_key TEXT)");
 rows.forEach(r=>{source.prepare('INSERT INTO jobs VALUES(?,?,?)').run(r.job_id,r.job_id,JSON.stringify(r));source.prepare('INSERT INTO memberships VALUES(?,?)').run('t',r.job_id);target.prepare('INSERT INTO facts VALUES(?,?,?,?)').run(r.job_id,r.job_id,'old',JSON.stringify({experience:'在校/应届'}));target.prepare('INSERT INTO decisions VALUES(?,?,?,?,?)').run('岗位','v:hash',r.job_id,r.job_id,'include');});
 let classified=0;const model={role:'岗位',version:'v',sha256:'hash'},result=materializeRole({source,target,model,match:()=>{classified++;return {decision:'include'};}});
 assert.equal(classified,0);assert.equal(result.included,4);assert.equal(target.prepare('SELECT count(*) n FROM facts').get().n,8);
 const pub=target.prepare('SELECT * FROM generations WHERE id=?').get(result.generation),jobs=readPublishedCandidates({filename:targetFile,database:sourceFile,publication:pub,filters:{employment_type:['实习','应届']}}).jobs;assert.equal(jobs.length,3);assert.equal(new Set(jobs.map(j=>j.key)).size,3);
 const sql='SELECT f.data FROM facts f WHERE rules_hash=?'+queryFilterSql('employment_type',['实习','应届'])+queryFilterSql('city',['深圳']);const selected=target.prepare(sql).all(PROCESSING_HASH,'实习','应届','深圳').map(r=>JSON.parse(r.data));assert.equal(selected.length,2);assert.equal(summarizeQuery(selected,{metric:'salary',filters:{}},pub).statistics.mean,30);
 assert.equal(materializeRole({source,target,model,match:()=>{throw Error('must reuse');}}).reused,true);
 source.prepare('UPDATE jobs SET content_hash=?,raw=? WHERE job_key=?').run('a2',JSON.stringify({...rows[0],employment_type:'全职 | 应届'}),'a');source.exec("UPDATE metadata SET value='2'");const increment=materializeRole({source,target,model,match:()=>{classified++;return {decision:'include'};}});assert.equal(increment.classified,1);assert.equal(classified,1);
 }finally{source.close();target.close();}
});


test('legacy dialogue preserves OR tags without converting graduate status into years',async()=>{
 const {conversationConditions}=await import('./job_assistant_chat.mjs');
 const {applyCareerGoal}=await import('./job_assistant_goal.mjs');
 const index={report:{},jobs:[]};
 const filters=conversationConditions(index,'实习或应届都可以');
 assert.deepEqual(filters.employment_type,['实习','应届']);assert.equal(filters.years,undefined);
 const goal=applyCareerGoal(filters,{stage:'internship',stage_source:'user'});
 assert.deepEqual(goal.employment_type,['实习','应届']);assert.equal(goal.career_stage,undefined);
 assert.equal(conversationConditions(index,'看看应届岗位').years,undefined);
 const {distribution,renderDonut,salaryExperienceGroups}=await import('../job_collector_ui/public/insight-profile-charts.js');
 const facts=rows.map(queryFacts);assert.equal(distribution(facts,'employment_type').find(r=>r.name==='应届').count,2);
 assert.match(renderDonut(facts,'employment_type','用工类型'),/<meter/);assert.doesNotMatch(renderDonut(facts,'employment_type','用工类型'),/<circle/);
 assert.equal(salaryExperienceGroups(facts).find(r=>r.name==='经验不限').order,Infinity);
});


test('source evidence keeps the actual field identity, including aliases',()=>{
 const raw={employment_type_raw:'全职',experience_raw:'在校生/应届生',tags_text:'校招',description:'招聘实习生'};
 const result=normalizeEmployment(raw);assert.deepEqual(result.employment_tags,['全职','实习','应届']);
 for(const e of result.employment_evidence)assert.ok(raw[e.source_field]?.includes(e.quote),JSON.stringify(e));
});
