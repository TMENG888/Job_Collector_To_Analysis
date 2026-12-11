import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {openQueryDatabase,createInsightQueryStore} from './insight-query-store.mjs';
import {evidenceBlocks} from './insight-query-agent.mjs';
import {PROCESSING_HASH} from './job_processing_rules.mjs';
import {beginUserTask,rememberTaskEvidence,reusableTaskEvidence} from './assistant_user_tasks.mjs';

const base='E:/Codex/work/2026-12-07-keyword-query-scope';fs.mkdirSync(base,{recursive:true});
const role='测试开发方向';
const plan=(filters={},followup=false)=>({version:2,role,followup,background:[],queries:['skills','tasks'].map((metric,i)=>({id:'q'+(i+1),role,question:metric==='skills'?'需要什么技能':'职责是什么',metric,keyword_view:'wordcloud',group:'none',filters}))});
function fixture(){
 const dataDir=fs.mkdtempSync(path.join(base,'case-')),database=path.join(dataDir,'source.sqlite'),filename=path.join(dataDir,'role-query.sqlite');
 fs.writeFileSync(path.join(dataDir,'processing-storage.json'),JSON.stringify({directory:dataDir}));
 const source=new DatabaseSync(database);source.exec('CREATE TABLE jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT)');
 const db=openQueryDatabase(filename),publication={id:'g',role,version:'v',rules_hash:PROCESSING_HASH,revision:'1',created:'2026-12-07T00:00:00Z'};
 db.prepare('INSERT INTO generations VALUES(?,?,?,?,?,?,?,?,?)').run('g',role,'v',PROCESSING_HASH,'1',publication.created,6,6,0);
 db.prepare('INSERT INTO publications VALUES(?,?)').run(role,'g');
 const examples=[
  ['a','本科','3-5年',['Python','Python','SQL'],['数据分析']],
  ['b','硕士','3-5年',['Java'],['架构设计']],
  ['c','本科','1-3年',['Excel'],['数据清洗']],
  ['d','本科','经验不限',['Docker'],['系统部署']],
  ['e','未明确','未明确',['Kubernetes'],['性能优化']],
  ['f','大专','3-5年',['Redis'],['数据采集']],
 ];
 const profiles=Object.fromEntries(examples.map(([key,,,skills,tasks])=>[key,{skills:skills.map(name=>({name,text:'熟练使用'+name})),tasks:tasks.map(name=>({name,text:'负责'+name}))}]));
 for(const [key,education,experience] of examples){
  const facts={education,experience_group:experience,city:'深圳',employment_tags:['全职']};
  source.prepare('INSERT INTO jobs VALUES(?,?,?)').run(key,'v','{}');
  db.prepare('INSERT INTO facts VALUES(?,?,?,?)').run(key,'v',PROCESSING_HASH,JSON.stringify(facts));
  db.prepare('INSERT INTO members VALUES(?,?,?,?)').run('g',key,'v','include');
 }
 let requested=[];
 const store=createInsightQueryStore({dataDir,database,readOnly:true,catalog:async()=>({roles:[]}),models:async()=>[],semanticProfiles:async(_role,rows)=>{requested=rows.map(r=>r.key);return Object.fromEntries(rows.map(r=>[r.key,profiles[r.key]]));}});
 return {publication,store,requested:()=>requested,close(){store.close();db.close();source.close();}};
}
test('chat year is normalized to an experience band; omitted education remains unrestricted',async()=>{
 const f=fixture();try{
  const p=validateQueryPlan(plan({experience:['4年']}));assert.deepEqual(p.queries[0].filters,{experience:['3-5年']});
  const result=await f.store.query(p,f.publication);
  assert.deepEqual(f.requested().sort(),['a','b','f']);
  for(const e of result){assert.equal(e.statistics.count,3);assert.equal(e.statistics.tagged_count,3);assert.deepEqual(e.filters,{experience:['3-5年']});}
  const skills=new Map(result[0].items.map(x=>[x.name,x.count]));assert.equal(skills.get('Python'),1);assert.equal(skills.get('Java'),1);assert.equal(skills.get('Redis'),1);assert(!skills.has('Excel'));assert(!skills.has('Docker'));
  for(const block of evidenceBlocks(result).filter(b=>b.type==='chart'))assert.match(block.title,/3-5年/);
 }finally{f.close();}
});
test('education AND experience are applied before extraction and both clouds use exactly that cohort',async()=>{
 const f=fixture();try{
  const p=validateQueryPlan(plan({education:['本科'],experience:['4年']})),result=await f.store.query(p,f.publication);
  assert.deepEqual(f.requested(),['a']);assert(result.every(e=>e.statistics.count===1));
  assert.deepEqual(result[0].items.map(x=>x.name).sort(),['Python','SQL']);
  assert(result[1].items.some(x=>x.name==='数据分析'));assert(!result[1].items.some(x=>x.name==='架构设计'));
  const state={},run=beginUserTask(state,{message:'指定范围',queries:p.queries});rememberTaskEvidence(state,run,result,'turn');
  assert(reusableTaskEvidence(state,p.queries[0],f.publication));
  assert.equal(reusableTaskEvidence(state,{...p.queries[0],filters:{}},f.publication),null);
 }finally{f.close();}
});
test('no scope uses the entire role; one condition only restricts that field; empty matches never widen',async()=>{
 const f=fixture();try{
  let result=await f.store.query(validateQueryPlan(plan()),f.publication);assert(result.every(e=>e.statistics.count===6));
  result=await f.store.query(validateQueryPlan(plan({education:['本科']})),f.publication);assert(result.every(e=>e.statistics.count===3));assert.deepEqual(f.requested().sort(),['a','c','d']);
  result=await f.store.query(validateQueryPlan(plan({education:['博士'],experience:['3-5年']})),f.publication);assert(result.every(e=>e.statistics.count===0&&e.items.length===0));
  assert(!evidenceBlocks(result).some(b=>b.view==='wordcloud'));
 }finally{f.close();}
});
test('explicit continuation keeps the scope, explicit clearing and new questions release it',()=>{
 const previous=validateQueryPlan(plan({education:['本科'],experience:['4年']}));
 assert.deepEqual(validateQueryPlan(plan({},true),{previous}).queries[1].filters,previous.queries[1].filters);
 assert.deepEqual(validateQueryPlan(plan({education:[],experience:[]},true),{previous}).queries[0].filters,{});
 assert.deepEqual(validateQueryPlan(plan(),{previous}).queries[0].filters,{});
});
