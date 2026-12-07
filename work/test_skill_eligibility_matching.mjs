import test from 'node:test';
import assert from 'node:assert/strict';
import {skillRecallFragments} from './matching_skill_scope.mjs';
import {matchVectorJobs} from './resume_vector_matching.mjs';
import {coverageVersion,requirementCoverage,coverageRankedJobs,validateRequirements} from './resume_requirement_coverage.mjs';
import {matchingJobCard} from '../job_collector_ui/public/resume-matching.js';
const vector=(n)=>Array.from({length:8},(_,i)=>Number(i===n));
test('merged field preserves skill quotes and cardinality but excludes tenure and responsibility clauses',()=>{
 const source=['3年以上开发经验，熟悉Rust和SQL，负责制定业务方案','掌握Kotlin并具有5年以上项目经验','具有保险行业经验','有三年团队管理经验','熟悉至少两种开发语言','本科毕业，每周出勤四天'];
 assert.deepEqual(skillRecallFragments(source),['熟悉Rust和SQL','掌握Kotlin','熟悉至少两种开发语言']);
 for(const x of skillRecallFragments(source))assert.ok(source.some(s=>s.includes(x)));
});
test('changing only duties, work history or education cannot change skill retrieval',async()=>{
 const jobs=[{key:'a',description:'Rust技能。供应链职责。硕士。'},{key:'b',description:'SQL技能。设计职责。本科。'},{key:'c',description:'只有职责。'}];
 const profile={skills:[{name:'Rust技能',evidence:'Rust技能'}],projects:[{responsibility:'供应链职责',evidence:'供应链职责'}],qualifications:[{text:'硕士',evidence:'硕士'}]};
 const semanticProfiles={a:{skills:[{quote:'Rust技能'}],tasks:[{quote:'供应链职责'}],qualifications:[{quote:'硕士'}]},b:{skills:[{quote:'SQL技能'}],tasks:[{quote:'设计职责'}],qualifications:[{quote:'本科'}]},c:{tasks:[{quote:'只有职责'}]}};
 const calls=[];const embeddings={model:'fixture',embed:async texts=>{calls.push(...texts);return {vectors:texts.map(t=>vector(t.includes('Rust')?0:1)),usage:{requests:0,input:0,estimate:0,unknown:0},encoded:0,reused:texts.length};}};
 const one=await matchVectorJobs({jobs,profile,semanticProfiles,embeddings});
 profile.projects=[{responsibility:'完全不同的经历',evidence:'完全不同的经历'}];profile.qualifications=[{text:'博士',evidence:'博士'}];semanticProfiles.a.tasks=[{quote:'新任务'}];
 const two=await matchVectorJobs({jobs,profile,semanticProfiles,embeddings});
 assert.deepEqual(one.ranked,two.ranked);assert.deepEqual(one.ranked.map(j=>j.key),['a','b']);assert.equal(one.performance.unindexed_rows,1);assert.ok(calls.every(t=>!/(职责|硕士|本科|经历|博士)/.test(t)));assert.deepEqual(one.ranked[0].retrieval.available_channels,['skills']);
});
const item=(id,kind,status)=>({id,kind,optional:false,importance:'normal',status,jd_evidence:'原文',resume_evidence:status==='not_evidenced'?'':'证据'});
test('duties never inflate skill coverage or ranking; qualification conflicts remain independent',()=>{
 const a={version:coverageVersion,complete:true,qualificationsComplete:true,qualifications:[],items:[item('s','skill','partial'),...Array.from({length:20},(_,i)=>item('t'+i,'task','met'))]};
 const b={version:coverageVersion,complete:true,qualificationsComplete:true,qualifications:[{optional:false,status:'unknown'}],items:[item('s','skill','met')]};
 const c={...b,qualifications:[{optional:false,status:'conflict'}]};
 assert.equal(requirementCoverage(a).total,1);assert.equal(requirementCoverage(a).percentage,0);
 assert.deepEqual(coverageRankedJobs([{key:'a',rank:1},{key:'b',rank:2},{key:'c',rank:3}],{a,b,c}).map(x=>x.key),['b','a','c']);
 const legacy=requirementCoverage({...a,version:'jd-requirement-coverage-v3'});assert.equal(legacy.scope,'legacy-capabilities');assert.equal(legacy.total,21);
});
test('model cannot reintroduce responsibilities as scored skill requirements',()=>{
 assert.throws(()=>validateRequirements({jobs:[{key:'a',requirements:[{id:'r1',kind:'task',requirement:'负责交付',optional:false,jd_evidence:'负责交付'}]}]},[{key:'a',jd:'负责交付'}]),/只允许skill/);
});
test('no skill evidence fails clearly without embedding responsibilities',async()=>{
 let called=false;
 await assert.rejects(matchVectorJobs({jobs:[],profile:{projects:[{responsibility:'流程运营',evidence:'流程运营'}]},embeddings:{embed:async()=>{called=true;}}}),/没有可检索的技能证据/);
 assert.equal(called,false);
});
test('new results explain skill score and display independent eligibility while legacy scores keep their label',()=>{
 const assessment={version:coverageVersion,complete:true,qualificationsComplete:true,items:[item('s','skill','met')],qualifications:[{requirement:'学历及在读资格',status:'unknown',optional:false,reason:'毕业状态待确认',jd_evidence:'本科',resume_evidence:'在读'}]};
 const html=matchingJobCard({key:'a',rank:1},null,assessment);
 assert.match(html,/技能符合率/);assert.match(html,/1 项待确认/);assert.match(html,/毕业状态待确认/);assert.match(html,/100.0%/);
 assert.doesNotMatch(matchingJobCard({key:'a',rank:1},null,{...assessment,version:'jd-requirement-coverage-v3'}),/技能符合率/);
});
