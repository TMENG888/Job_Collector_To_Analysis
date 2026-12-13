import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {buildSkillDictionary} from './matching-skill-dictionary.mjs';
import {compileSkills,skillHits,extractJobSkills,profileSkillEvidence,matchKeywordJobs,keywordMatchingVersion} from './resume_keyword_matching.mjs';
import {requirementCoverage} from '../job_collector_ui/public/resume-coverage.js';
import {matchingJobCard,filterMatchingJobs} from '../job_collector_ui/public/resume-matching.js';
import {createResumeMatching} from './resume_matching.mjs';
const root='E:/Codex/temp/20261124-keyword-matching';await fs.mkdir(root,{recursive:true});
const dictionary=buildSkillDictionary('研发'),compiled=compileSkills(dictionary);
const shared=names=>({hash:JSON.stringify(names),complete:true,skills:names.map(name=>({name,quote:name,optional:false})),tasks:[]});
const profile=names=>({summary:'项目技能',skills:names.map(name=>({name,evidence:`使用${name}开发项目`})),projects:[],query_facets:['技能','职责','项目','业务'],matching_query:names.join(' ')});
const job=(key,description,extra={})=>({key,job_name:'研发',company:key,city:'北京',description,...extra});
test('canonical aliases, overlapping words and word boundaries',()=>{
 const hits=skillHits('JavaScript MySQL Spring Boot Python3 Golang',compiled).map(x=>x.canonical);
 assert.deepEqual(hits,['JavaScript','MySQL','Spring Boot','Python','Go']);
 assert.deepEqual(skillHits('C++ C#',compiled).map(x=>x.canonical),['C++','C#']);
 assert.deepEqual(skillHits('不会Python；计划学习Java；掌握Docker',compiled).map(x=>x.canonical),['Docker']);
});
test('choice requirements, optional sections and non-job content',()=>{
 const rows=extractJobSkills('公司简介\n我们使用React\n任职要求\n掌握Python或Java\n熟悉MySQL\n加分项\n了解Docker\n岗位职责\n使用Python或Java\n福利待遇\n学习Rust',compiled);
 assert.equal(rows.length,3);assert.deepEqual(rows[0].alternatives,['Java','Python']);
 assert.equal(rows[2].optional,true);assert.ok(!rows[0].optional);
 const clauses=extractJobSkills('掌握Python，熟悉Docker者优先',compiled);assert.equal(clauses[0].optional,false);assert.equal(clauses[1].optional,true);
 assert.equal(extractJobSkills('掌握Python、Java或Go',compiled).length,1);
 assert.equal(extractJobSkills('掌握Python\n熟悉Python或Java',compiled).length,1);
});
test('eight of ten is 80 percent, optional skills do not inflate and empty denominator stays null',async()=>{
 const skills=['Python','Java','Docker','Git','Linux','MySQL','Redis','Kafka','Spark','Hadoop'];
 const result=await matchKeywordJobs({jobs:[job('a','任职要求\n'+skills.join('；')+'\n加分项\nRust'),job('b','待遇丰厚，学历不限')],profile:profile(skills.slice(0,8).concat('Rust')),dictionary,semanticProfiles:{a:shared(skills)}});
 assert.equal(requirementCoverage(result.coverage.a).percentage,80);assert.equal(result.ranked[0].skill_percentage,80);
 assert.equal(requirementCoverage(result.coverage.b).percentage,null);
 const html=matchingJobCard(result.ranked[0],null,result.coverage.a);assert.match(html,/任职技能匹配度/);assert.match(html,/80.0%/);assert.ok(!html.includes('向量'));
});
test('current profile edits cannot restore a deleted skill from stale quotes or query',async()=>{
 const p=profile(['Python']);p.skills[0].evidence='使用Python和Docker开发项目';p.matching_query='Python Docker';
 assert.deepEqual([...profileSkillEvidence(p,compiled).keys()],['Python']);
 const r=await matchKeywordJobs({jobs:[job('a','必须掌握Docker')],profile:p,dictionary,semanticProfiles:{a:shared(['Docker'])}});assert.equal(r.ranked[0].skill_percentage,0);assert.equal(r.ranked[0].bm25_score,0);
 p.skills[0].name='计划学习Python';assert.equal(profileSkillEvidence(p,compiled).size,0);
});
test('cache reuse is independent of profile and invalidates changed body and dictionary',async()=>{
 const cacheFile=path.join(await fs.mkdtemp(path.join(root,'cache-')),'cache.json');let jobs=[job('a','Python'),job('b','Java')];
 const run=p=>matchKeywordJobs({jobs,profile:p,dictionary,cacheFile});
 assert.equal((await run(profile(['Python']))).performance.extracted_skill_jobs,2);
 const second=await run(profile(['Java']));assert.equal(second.performance.reused_skill_jobs,2);assert.equal(second.ranked[0].key,'b');
 jobs[1].description='Java Docker';assert.equal((await run(profile(['Java']))).performance.extracted_skill_jobs,1);
 const changed=buildSkillDictionary('研发',{id:'s',sha256:'new',classifierVersion:'v2',schema:{role:'研发',retrieval:{skill_keywords:['专用技术']}}});
 assert.equal((await matchKeywordJobs({jobs,profile:profile(['Python']),dictionary:changed,cacheFile})).performance.extracted_skill_jobs,2);
});
test('full pool stays available to manual filters beyond the former 500-candidate cutoff',async()=>{
 const jobs=Array.from({length:510},(_,i)=>job(String(i),i===509?'Python':'Python Docker',{city:i===509?'深圳':'北京'}));
 const result=await matchKeywordJobs({jobs,profile:profile(['Python']),dictionary});
 assert.equal(result.ranked.length,510);assert.equal(filterMatchingJobs(result.ranked,{city:'深圳'}).length,1);
});
test('dictionary schema adds vocabulary without inventing a requirement; conflicts stay separate',()=>{
 const d=buildSkillDictionary('研发',{schema:{role:'研发',retrieval:{skill_keywords:['专用技术']},semantics:{skills:{normalization:[{canonical:'错误合并',aliases:['Python','Java']}]}}}});
 assert.equal(d.warnings.length,1);assert.ok(d.entries.some(e=>e.canonical==='专用技术'));
 assert.deepEqual(extractJobSkills('要求Python',compileSkills(d)).map(r=>r.requirement),['Python']);
 assert.throws(()=>buildSkillDictionary('研发',{schema:{role:'其他'}}));
});
test('new default runs and profile updates never call vectors, reranker or per-JD model; assess is a no-op',async()=>{
 const directory=await fs.mkdtemp(path.join(root,'integration-'));let calls=0,schemas=0;
 const jobs=[job('a','Python Docker'),job('b','Python')],index={roleSnapshots:{研发:{model_version:'v1',jobs:jobs.map(({key})=>({key}))}},jobs,report:{revision:'r1'}};
 const model={status:async()=>({configured:true,usage:{input:calls*100,output:calls*30,estimate:calls*.001,unknown:0,inFlight:0}}),request:async()=>{calls++;return {...profile(['Python']),reply:'已更新'};},cancel(){}};
 const service=createResumeMatching({directory,dataDir:directory,store:{load:async()=>index},catalog:async()=>({roles:[{role:'研发',status:'ready'}]}),skillSchema:async(role,snapshot)=>{schemas++;assert.equal(snapshot.model_version,'v1');return {schema:{role},id:'s',sha256:'s1',classifierVersion:'v1'};},modelFactory:()=>model,compute:()=>{throw Error('禁止调用旧计算');}});
 const settle=async()=>{for(let i=0;i<500&&service.busy;i++)await new Promise(r=>setTimeout(r,10));assert.equal(service.busy,false);};
 const run=await service.start({requestId:randomUUID(),role:'研发',shareConfirmed:true,resume:'使用Python开发项目，负责业务接口实现、自动化数据采集、数据库存储与应用部署，维护生产服务的可靠运行。'});await settle();
 const result=await service.result(run.id);assert.equal(result.version,keywordMatchingVersion);assert.equal(calls,1);assert.equal(schemas,1);assert.equal(result.jobs[0].key,'b');assert.equal(result.performance.embedding_calls,0);
 await service.assess({id:run.id,keys:['a'],shareConfirmed:true,requestId:randomUUID()});assert.equal(calls,1);
 const revision=await service.message({id:run.id,message:'仍然保留Python技能',documents:[],shareConfirmed:true,requestId:randomUUID()});await settle();
 const updated=await service.result(revision.id);assert.equal(calls,2);assert.equal(updated.performance.reused_skill_jobs,2);await service.close();
});
