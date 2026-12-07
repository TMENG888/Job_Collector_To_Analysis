import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {boundProfileSearchHint} from './profile_preparation.mjs';
import {openQueryDatabase} from './insight-query-store.mjs';
import {queryPublishedSets} from './insight-set-query.mjs';
import {prepareRoleQueries} from './insight-query-worker.mjs';
import {readProfileDiagnosis} from './profile_matching_diagnosis.mjs';
import {verifyCareerPool} from './mixed-career-agent.mjs';
import {profileSourcesPreserved} from './profile_library.mjs';
import {profileMatchingEvidenceText} from './resume_matching_memory.mjs';

test('derived query length cannot erase facts or alter source evidence',()=>{
 const value={matching_query:'Python;'.repeat(60),skills:[{name:'Python',evidence:'原文证据'}],projects:[{name:'project',responsibility:'职责'}]},original=structuredClone(value);
 const audit=boundProfileSearchHint(value);assert.equal(value.matching_query.length,220);assert.ok(original.matching_query.startsWith(value.matching_query));assert.deepEqual(value.skills,original.skills);assert.deepEqual(value.projects,original.projects);assert.equal(audit.original,original.matching_query);assert.equal(boundProfileSearchHint(value),null);
 const unicode={matching_query:'a'.repeat(219)+'😀'+'b'};boundProfileSearchHint(unicode);assert.equal(unicode.matching_query,'a'.repeat(219));
});
test('additive history preserves original evidence, while removal prevents later resurrection',()=>{
 const doc={kind:'document',text:'本科在读，Python实习，原始职责详情'},a={id:'a',profile:{skills:[]},sources:[doc],changes:[]};
 const b={id:'b',parent:'a',profile:{skills:[{name:'Playwright'}]},sources:[doc,{kind:'message',text:'补充Playwright'}],changes:[{op:'add'}]};
 assert.equal(profileSourcesPreserved(b,[a,b]),true);assert.match(profileMatchingEvidenceText({...b,evidence_sources_preserved:true}),/原始职责详情/);
 const c={...b,id:'c',parent:'b',changes:[{op:'remove'}],sources:[...b.sources,{kind:'message',text:'删除Python'}]};
 const d={...b,id:'d',parent:'c',changes:[{op:'add'}],sources:[...c.sources,{kind:'message',text:'新增SQL'}]};
 assert.equal(profileSourcesPreserved(d,[a,b,c,d]),false);
 const replacement={...a,id:'r',parent:'d',sources:[{kind:'document',text:'新简历'}]};assert.equal(profileSourcesPreserved(replacement,[a,b,c,d,replacement]),true);
});
test('diagnosis retains recorded rank and policy without inventing ranks for legacy records',async()=>{
 const job={key:'j',rank:4,retrieval_rank:2,ranking:{status:'needs_confirmation',evidenceScore:.4},description:'需要Python'};
 const group={target:{role:'a'},profile_id:'p',profile_version:'v',result_id:'r',performance:{matching_policy:'skills-eligibility-v1'},selected:[{key:'j',job}]};
 const w={profileId:'p',profileVersion:'v',profileResults:{p:[group]}},matching={profileLibrary:{get:async()=>({version:'v',sources:[{kind:'document',text:'会Python'}]})}};
 const read=()=>readProfileDiagnosis(w,{workspace_roles:[]},matching,async r=>r);
 const result=await read();assert.equal(result.reports[0].candidates[0].rank,4);assert.equal(result.reports[0].candidates[0].position,1);assert.equal(result.reports[0].candidates[0].retrieval_rank,2);assert.equal(result.reports[0].retrieval_context.matching_policy,'skills-eligibility-v1');
 delete job.ranking;delete job.rank;delete job.retrieval_rank;assert.equal((await read()).reports[0].candidates[0].ranking,null);
 group.ranked=[{key:'candidate',rank:8,job_name:'待核验岗位',description:'浏览器自动化与任务恢复'}];
 const targeted=await readProfileDiagnosis(w,{workspace_roles:[],job_key:'candidate'},matching,async r=>r);
 assert.equal(targeted.reports[0].candidates[0].recommended,false);assert.equal(targeted.reports[0].candidates[0].position,null);assert.equal(targeted.reports[0].candidates[0].rank,8);assert.equal(targeted.reports[0].selected_count,1);
 assert.ok(targeted.reports[0].candidates[0].evidence.some(e=>e.quote.includes('任务恢复')));
});
test('published set query uses IDs, honors filters, and rejects stale or mixed publications',async()=>{
 const base='E:/Codex/temp/2026-12-04-工具链路验收';await fs.mkdir(base,{recursive:true});const dir=await fs.mkdtemp(base+'/sets-'),filename=dir+'/query.sqlite',database=dir+'/source.sqlite';
 const source=new DatabaseSync(database),target=openQueryDatabase(filename);
 source.exec("CREATE TABLE jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT);CREATE TABLE metadata(key TEXT,value TEXT);INSERT INTO metadata VALUES('revision','1');CREATE TABLE tasks(task_id TEXT,archived INTEGER);INSERT INTO tasks VALUES('t',0);CREATE TABLE memberships(task_id TEXT,job_key TEXT)");
 for(let n=1;n<=4;n++){source.prepare('INSERT INTO jobs VALUES(?,?,?)').run('j'+n,'h'+n,JSON.stringify({job_name:'job'+n,job_description:'text'+n,city:n%2?'北京':'深圳'}));source.prepare('INSERT INTO memberships VALUES(?,?)').run('t','j'+n);}
 const models=['a','b'].map(role=>({role,version:'v',sha256:'hash',file:'fixture'}));
 try{
 await prepareRoleQueries({source,target,models,resolveMatcher:m=>({metadata:m,match:raw=>({decision:(m.role==='a'?raw.job_name!=='job4':raw.job_name!=='job1')?'include':'exclude'})})});
 const publications=models.map(m=>target.prepare('SELECT g.* FROM publications p JOIN generations g ON g.id=p.generation WHERE p.role=?').get(m.role));
 const run=targets=>queryPublishedSets({filename,database,targets,publications});
 const result=run([{role:'a'},{role:'b'}]);assert.equal(result.intersection.count,2);assert.equal(result.union.count,4);assert.deepEqual(result.intersection.keys,['j2','j3']);
 assert.equal(run([{role:'a',filters:{city:['北京']}},{role:'b',filters:{city:['北京']}}]).intersection.count,1);
 assert.throws(()=>queryPublishedSets({filename,database,targets:[{role:'a'},{role:'b'}],publications:[publications[0],{...publications[1],revision:'2'}]}),/同一数据版本/);
 source.exec("UPDATE metadata SET value='2'");assert.throws(()=>run([{role:'a'},{role:'b'}]),/源数据已变化/);
 }finally{source.close();target.close();}
});
test('verification refills unique candidates without accepting conflicts or relaxing requested scope',async()=>{
 const job=(key,n)=>({key,rank:n,job_name:key,description:'需要Python，三年工作经验',city:'深圳'}),calls=[];
 const assess=async({jobs,cache})=>{for(const j of jobs){calls.push(j.key);cache[j.key]={version:'jd-skill-eligibility-v4',complete:true,qualificationsComplete:true,items:[{id:'s',kind:'skill',optional:false,importance:'core',status:'met',jd_evidence:'需要Python',resume_evidence:'会Python'}],qualifications:j.key==='conflict'?[{id:'q',optional:false,status:'conflict'}]:[]};}};
 const verify=async(_model,input)=>({limitation:'',selected:input.jobs.slice(0,input.target.count).map(j=>({key:j.key,student:{status:'unknown',quote:''},ownership:{status:'unknown',quote:''},matches:[{skill:'Python',profile_quote:'会Python',jd_quote:'需要Python'}],gaps:[],reason:'有证据'}))});
 let loads=0;
 const result=await verifyCareerPool({jobs:[job('conflict',1),job('a',2)],profileText:'会Python',target:{role:'研发',count:2,filters:{city:['深圳']}},preferences:{student:true},assess,verify,loadMore:async keys=>{loads++;assert.deepEqual(keys,['conflict','a']);return [job('a',2),job('b',3)];}});
 assert.deepEqual(result.selected.map(s=>s.key),['a','b']);assert.deepEqual(calls,['conflict','a','b']);assert.equal(loads,1);assert.equal(result.rounds.length,2);
});
