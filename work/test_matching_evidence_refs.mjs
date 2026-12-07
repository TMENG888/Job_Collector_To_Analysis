import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';
import {buildMatchingEvidence,materializeMatchingEvidence} from './matching_evidence_refs.mjs';
import {createTypedExtraction} from './matching_typed_extraction.mjs';
import {createResumeMatching} from './resume_matching.mjs';
import {requestCareerVerification,verifyCareerSelection} from './mixed-career-agent.mjs';
import {validateJudgments} from './resume_requirement_coverage.mjs';
process.env.LANGSMITH_TRACING='false';
const empty=()=>({skills:[],tasks:[],education:[],experience:[],qualities:[],limitations:[]});
const item=(id,overrides={})=>({evidence_id:id,polarity:'positive',subject:'self',practice:'actual',responsibility:'unspecified',...overrides});
const root='E:/Codex/temp/20261127-evidence-ids';await fs.mkdir(root,{recursive:true});
test('qualification drafts retain the original exception context without inventing a typed category',()=>{
 const text='要求有2年以上经验（优秀应届生可放宽），熟悉Python。',quote='2年以上经验',start=text.indexOf(quote);
 const options=buildMatchingEvidence(text,{qualifications:[{text:quote,start,end:start+quote.length}]});
 const row=options.find(o=>o.text===quote);assert.ok(row);assert.equal(row.context,text);assert.ok(options.some(o=>o.text.includes('优秀应届生可放宽')));
});
test('real failing phrase is taken from source by ID, never copied from model',()=>{
 const doc={key:'j',kind:'jd',text:'头脑灵活，熟练使用CC工具，可独立完成定点站点爬取任务。'};const options=buildMatchingEvidence(doc.text),o=options.find(x=>x.text==='可独立完成定点站点爬取任务。');
 const reply={documents:[{key:'j',...empty(),tasks:[item(o.id,{subject:'requirement',practice:'unspecified',responsibility:'independent',text:'能够独立完成定点站点爬取任务'})]}]};
 const result=materializeMatchingEvidence(reply,doc,options);assert.equal(result.tasks[0].text,doc.text.slice(o.start,o.end));assert(!result.tasks[0].text.includes('能够'));assert.equal(result.tasks[0].responsibility,'independent');
});
test('negative, other-person, conceptual and planned evidence cannot enter positive retrieval',()=>{
 const doc={key:'r',kind:'resume',text:'参与接口开发；部署由同学负责。我未使用Docker，仅了解概念。计划学习Redis。'};const options=buildMatchingEvidence(doc.text),find=t=>options.find(o=>o.text.startsWith(t)).id;
 const r=materializeMatchingEvidence({documents:[{key:'r',...empty(),tasks:[item(find('参与接口开发'),{responsibility:'participated'}),item(find('部署由同学负责'),{subject:'other'})],skills:[item(find('我未使用Docker'),{polarity:'negative'}),item(find('仅了解概念'),{practice:'conceptual'}),item(find('计划学习Redis'),{practice:'planned'})]}]},doc,options);
 assert.equal(r.tasks.length,1);assert.equal(r.tasks[0].responsibility,'participated');assert.equal(r.skills.length,0);assert.equal(r.limitations.length,4);assert(r.limitations.find(s=>s.text.startsWith('仅了解')).context.includes('未使用Docker'));
});
test('mixed clauses retain context and optional technology expressions are not split by slash or 或',()=>{
 const text='本科以上，熟悉MySQL或PostgreSQL之一，沟通良好。';const options=buildMatchingEvidence(text);assert(options.some(o=>o.text==='熟悉MySQL或PostgreSQL之一'&&o.context===text));assert(!options.some(o=>o.text==='MySQL'));
 assert.throws(()=>materializeMatchingEvidence({documents:[{key:'j',...empty(),skills:[item('E999')]}]},{key:'j',kind:'jd',text},options),/未知证据ID/);
});
test('one invalid JD is isolated, valid peer and resume remain usable; cache skips model',async()=>{
 const directory=await fs.mkdtemp(root+'/isolated-');let requests=0;const failures=[];
 const api=createTypedExtraction({directory,model:{status:async()=>({model:'fixture'}),request:async(_,data)=>{requests++;const d=data.documents[0];return {documents:[{key:d.key,...empty(),skills:[item(d.key==='bad'?'missing':d.evidence_options[0].id,{subject:'requirement',practice:'unspecified'})]}]};}}});
 const docs=[{key:'bad',kind:'jd',text:'Python'},{key:'good',kind:'jd',text:'Python'}];const result=await api.extract(docs,{isolateFailures:true,onFailure:f=>failures.push(f)});assert.deepEqual(Object.keys(result),['good']);assert.equal(failures.length,1);assert.equal(requests,3);await api.extract([docs[1]]);assert.equal(requests,3);
});
test('checkpoints survive service recreation and isolate profile version/model',async()=>{
 const directory=await fs.mkdtemp(root+'/checkpoints-'),args={profileId:'p',profileVersion:'v1',role:'agent',model:'test'};
 const first=await createResumeMatching({directory}).coverageCheckpoint(args);await first.save({j:{complete:true,jdHash:'source'}});
 const service=createResumeMatching({directory}),restored=await service.coverageCheckpoint(args);assert.equal(restored.cache.j.jdHash,'source');assert.deepEqual((await service.coverageCheckpoint({...args,profileVersion:'v2'})).cache,{});assert.deepEqual((await service.coverageCheckpoint({...args,model:'other'})).cache,{});
});
test('candidate verification resolves both resume and JD IDs, no rewritten quotation',async()=>{
 const input={profile:'我用Python开发接口。',jobs:[{key:'j',job_name:'Python实习',description:'熟悉Python，参与接口开发。'}],target:{count:1},preferences:{}};
 const model={request:async(_,data)=>({selected:[{key:'j',student:{status:'unknown',evidence_id:''},ownership:{status:'supported',evidence_id:data.jobs[0].evidence_options.find(o=>o.text==='参与接口开发。').id},matches:[{skill:'Python',profile_evidence_id:data.profile_evidence_options[0].id,jd_evidence_id:data.jobs[0].evidence_options.find(o=>o.text==='熟悉Python').id}],gaps:[],reason:'有实践证据'}],limitation:''})};
 const result=await requestCareerVerification(model,input);assert.equal(result.selected[0].matches[0].profile_quote,input.profile);assert.equal(verifyCareerSelection(result,{jobs:input.jobs,profileText:input.profile,target:input.target,preferences:{}}).selected.length,1);
});
test('capability and qualification evidence IDs are materialized and unknown IDs rejected',()=>{
 const resume='本科在读。我用Python开发接口。',options=buildMatchingEvidence(resume),jobs=[{key:'j',requirements:[{id:'r1',kind:'skill'}],qualifications:[{id:'q1'}]}];
 const reply={jobs:[{key:'j',summary:'核验',items:[{id:'r1',status:'met',reason:'有实践',resume_evidence_id:options.find(e=>e.text==='我用Python开发接口。').id}],qualifications:[{id:'q1',status:'unknown',reason:'在读',resume_evidence_id:options[0].id}]}]};
 const result=validateJudgments(reply,jobs,resume);assert.equal(result.j.items[0].resume_evidence,'我用Python开发接口。');reply.jobs[0].items[0].resume_evidence_id='E999';assert.throws(()=>validateJudgments(reply,jobs,resume),/证据ID/);
});
