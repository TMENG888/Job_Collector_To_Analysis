import test from 'node:test';
import assert from 'node:assert/strict';
import {coverageVersion,requirementCoverage,coverageRankedJobs,validateRequirements,validateJudgments,assessRequirementJobs,requirementPrompt} from './resume_requirement_coverage.mjs';
const resume='使用Python开发检索系统，负责接口实现与性能优化。';
const requirements=Array.from({length:12},(_,i)=>({id:'r'+(i+1),requirement:'能力'+(i+1),kind:'skill',optional:i>=10,jd_evidence:'岗位明确要求'+(i+1)}));
const assessment={version:coverageVersion,complete:true,summary:'示例',items:requirements.map((r,i)=>({...r,status:i<8||i>=10?'met':i===8?'partial':'not_evidenced',resume_evidence:i===9?'':'使用Python',reason:'证据核对'}))};
test('8 fully met of 10 main requirements is exactly 80%, partial and optional do not inflate it',()=>{
  assert.deepEqual(requirementCoverage(assessment),{scope:'skills',total:10,matched:8,partial:1,notEvidenced:1,optional:2,percentage:80});
  assert.equal(requirementCoverage({...assessment,complete:false}),null);
  assert.equal(requirementCoverage({...assessment,items:[]}).percentage,null);
  assert.equal(requirementCoverage({items:assessment.items}),null);
  assert.equal(requirementCoverage({...assessment,items:assessment.items.map(r=>({...r,resume_evidence:''}))}),null);
});
test('coverage order is independent of original logits and other candidates',()=>{
  const jobs=[{key:'a',rank:1,rerank_score:10},{key:'b',rank:2,rerank_score:-5},{key:'c',rank:3,rerank_score:3}];
  const full={...assessment,items:assessment.items.filter(r=>r.status==='met')};
  const cache={a:assessment,b:full};assert.deepEqual(coverageRankedJobs(jobs,cache).map(j=>j.key),['b','a','c']);
  assert.equal(requirementCoverage(full).percentage,100);assert.equal(requirementCoverage(cache.a).percentage,80);assert.equal(requirementCoverage(cache.c),null);assert.deepEqual(jobs.map(j=>j.key),['a','b','c']);
});
test('requirements cannot duplicate or invent JD evidence; judgments cannot change the denominator',()=>{
  const jd='熟悉Python或Java，具备接口开发能力。',jobs=[{key:'a',jd}],r={id:'r1',requirement:'Python或Java至少一种',kind:'skill',optional:false,jd_evidence:'熟悉Python或Java'};
  const extracted=validateRequirements({jobs:[{key:'a',qualifications:[],qualities:[],requirements:[r]}]},jobs);assert.equal(extracted.a.length,1);
  assert.throws(()=>validateRequirements({jobs:[{key:'a',qualifications:[],qualities:[],requirements:[r,{...r,id:'r2'}]}]},jobs),/重复/);
  assert.throws(()=>validateRequirements({jobs:[{key:'a',qualifications:[],qualities:[],requirements:[{...r,jd_evidence:'精通Rust'}]}]},jobs),/原文/);
  const inputs=[{key:'a',qualifications:[],qualities:[],requirements:extracted.a}],item={id:'r1',status:'met',resume_evidence:'使用Python',reason:'满足任选项Python'};
  assert.equal(requirementCoverage(validateJudgments({jobs:[{key:'a',qualifications:[],summary:'符合',items:[item]}]},inputs,resume).a).percentage,100);
  assert.throws(()=>validateJudgments({jobs:[{key:'a',qualifications:[],summary:'符合',items:[]}]},inputs,resume));
  assert.throws(()=>validateJudgments({jobs:[{key:'a',qualifications:[],summary:'符合',items:[{...item,resume_evidence:'精通Java'}]}]},inputs,resume),/真实简历证据/);
});
test('extracts requirements without resume, checkpoints before judging, and reuses valid paid work',async()=>{
  let extractions=0,judgments=0,fail=true,saves=0;const cache={},jobs=[{key:'a',title:'研发',jd:'熟悉Python。'}];
  const model={async request(prompt,data){if(prompt===requirementPrompt){extractions++;assert.equal(data.resume,undefined);return {jobs:[{key:'a',qualifications:[],qualities:[],requirements:[{id:'r1',requirement:'熟悉Python',kind:'skill',optional:false,jd_evidence:'熟悉Python'}]}]};}
    assert.equal(data.jobs[0].title,'研发');assert.equal(data.jobs[0].jd,'熟悉Python。');judgments++;if(fail){fail=false;throw Error('模拟中断');}return {jobs:[{key:'a',qualifications:[],summary:'符合',items:[{id:'r1',status:'met',resume_evidence:'使用Python',reason:'有开发实践'}]}]};}};
  const params={jobs,resume,model,budget:{limit:.5,spent:0},cache,onSave:async()=>{saves++;}};
  await assert.rejects(assessRequirementJobs(params),/模拟中断/);assert.equal(cache.a.requirements.length,1);assert.equal(requirementCoverage(cache.a),null);
  await assessRequirementJobs(params);assert.equal(extractions,1);assert.equal(judgments,2);assert.equal(saves,2);assert.equal(requirementCoverage(cache.a).percentage,100);
  await assessRequirementJobs(params);assert.equal(extractions,1);assert.equal(judgments,2);
});

test('a malformed evidence quote is repaired once without relaxing validation or changing requirements',async()=>{
 const jobs=[{key:'a',title:'开发',jd:'熟悉Python。'}],cache={};let judged=0;
 const model={request:async(prompt,data)=>{
  if(prompt===requirementPrompt)return {jobs:[{key:'a',qualifications:[],qualities:[],requirements:[{id:'r1',requirement:'Python',kind:'skill',optional:false,jd_evidence:'熟悉Python'}]}]};
  judged++;if(judged===2)assert.match(data.validation_error,/真实简历证据/);
  return {jobs:[{key:'a',qualifications:[],summary:'核验',items:[{id:'r1',status:'met',resume_evidence:judged===1?'精通Python':'使用Python',reason:'有原文'}]}]};
 }};
 await assessRequirementJobs({jobs,resume,model,cache});assert.equal(judged,2);assert.equal(requirementCoverage(cache.a).percentage,100);
});

test('exhausting one invalid batch keeps its items pending and still judges later jobs',async()=>{
 const jobs=['a','b','c','d'].map(key=>({key,title:'开发',jd:'熟悉Python。'})),cache={};let attempts=0;
 const model={request:async(prompt,data)=>{
  if(prompt===requirementPrompt)return {jobs:data.jobs.map(j=>({key:j.key,qualifications:[],qualities:[],requirements:[{id:'r1',requirement:'Python',kind:'skill',optional:false,jd_evidence:'熟悉Python'}]}))};
  attempts++;return {jobs:data.jobs.map(j=>({key:j.key,qualifications:[],summary:'核验',items:[{id:'r1',status:'met',resume_evidence:j.key==='a'?'虚构证据':'使用Python',reason:'核对'}]}))};
 }};
 await assert.rejects(assessRequirementJobs({jobs,resume,model,cache}),/1条岗位/);assert.equal(attempts,5);assert.equal(requirementCoverage(cache.a),null);assert.equal(requirementCoverage(cache.b).percentage,100);assert.equal(requirementCoverage(cache.c).percentage,100);assert.equal(requirementCoverage(cache.d).percentage,100);
});

test('capability and qualification are jointly judged in one call and cached',async()=>{
 const {qualificationReviewVersion,requirementJudgmentPrompt}=await import('./resume_requirement_coverage.mjs');
 const jobs=[{key:'j',title:'Agent工程师',jd:'本科及以上学历。熟悉Python。'}],cache={};let calls=0;
 const model={request:async(prompt,data)=>{calls++;
  if(prompt===requirementPrompt)return {jobs:[{key:'j',requirements:[{id:'r1',requirement:'Python',kind:'skill',optional:false,evidence_id:'E1'}],qualifications:[{id:'q1',requirement:'本科',kind:'education',optional:false,evidence_id:'E1'}],qualities:[]}]};
  assert.equal(prompt,requirementJudgmentPrompt);assert.equal(data.jobs[0].qualifications.length,1);
  return {jobs:[{key:'j',summary:'Python实践',items:[{id:'r1',status:'met',resume_evidence:'Python',reason:'有实践'}],qualifications:[{id:'q1',status:'unknown',resume_evidence:'本科在读',reason:'岗位未说明接受在读，待确认'}]}]};
 }};
 await assessRequirementJobs({jobs,resume:'本科在读，使用Python。',model,cache});
 assert.equal(cache.j.items[0].status,'met');assert.equal(cache.j.qualifications[0].status,'unknown');assert.equal(cache.j.qualificationReviewVersion,qualificationReviewVersion);
 await assessRequirementJobs({jobs,resume:'本科在读，使用Python。',model,cache});assert.equal(calls,2);
});

test('legacy qualification cache is rejudged jointly; interruption is not a completed recommendation',async()=>{
 const {requirementJudgmentPrompt,coverageHash}=await import('./resume_requirement_coverage.mjs');
 const jd='本科以上，Python',text='本科在读，使用Python',q={id:'q1',kind:'education',optional:false,requirement:'本科以上',jd_evidence:'本科以上'},cache={j:{version:coverageVersion,jdHash:coverageHash(jd),requirements:[{id:'r1',kind:'skill',optional:false,requirement:'Python',jd_evidence:'Python'}],qualificationRequirements:[q],qualities:[],currentDate:'2026-11-27',resumeHash:coverageHash(text),complete:true,qualificationsComplete:true,summary:'初稿',items:[{id:'r1',kind:'skill',optional:false,status:'met',jd_evidence:'Python',resume_evidence:'Python'}],qualifications:[{...q,status:'met',resume_evidence:'本科在读'}]}};
 let calls=0;
 const model={request:async(prompt)=>{assert.equal(prompt,requirementJudgmentPrompt);calls++;if(calls===1)throw Error('模拟联合核验网络中断');return {jobs:[{key:'j',summary:'核验',items:[{id:'r1',status:'met',resume_evidence:'Python',reason:'有实践'}],qualifications:[{id:'q1',status:'unknown',resume_evidence:'本科在读',reason:'入职学历待确认'}]}]};}};
 const params={jobs:[{key:'j',title:'开发',jd}],resume:text,model,cache,currentDate:'2026-11-27'};
 await assert.rejects(assessRequirementJobs(params),/网络中断/);assert.equal(requirementCoverage(cache.j),null);assert.equal(cache.j.items[0].status,'met');
 await assessRequirementJobs(params);assert.equal(cache.j.complete,true);assert.equal(cache.j.qualifications[0].status,'unknown');assert.equal(calls,2);
});
