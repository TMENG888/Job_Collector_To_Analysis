import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createUnifiedJdExtraction,unifiedJdPrompt} from './matching_unified_jd.mjs';
import {assessRequirementJobs,requirementJudgmentPrompt,requirementPrompt,requirementCoverage,validateJudgments} from './resume_requirement_coverage.mjs';
import {createRecruiterModel} from './job-recruiter-model.mjs';

const root='E:/Codex/temp/2026-12-02-unified-matching';
await fs.mkdir(root,{recursive:true});
const directory=()=>fs.mkdtemp(root+'/test-');
const docs=Array.from({length:12},(_,i)=>({key:'j'+i,title:'开发实习生'+i,kind:'jd',text:'熟悉Python或Java。\n参与接口开发。\n本科在读。\n沟通能力良好。',metadata:{employment_type:'实习'}}));
const empty={skills:[],tasks:[],education:[],experience:[],qualities:[],limitations:[]};
function extraction(data){const result={
 documents:data.jobs.map(d=>({key:d.key,...empty,skills:[{evidence_id:d.evidence_options[0].id,polarity:'positive',subject:'requirement',practice:'unspecified',responsibility:'unspecified'}],tasks:[{evidence_id:d.evidence_options[1].id,polarity:'positive',subject:'requirement',practice:'unspecified',responsibility:'participated'}],education:[{evidence_id:d.evidence_options[2].id}],qualities:[{evidence_id:d.evidence_options[3].id}]})),
 jobs:data.jobs.map(d=>({key:d.key,requirements:[{id:'r1',requirement:'熟悉Python或Java',kind:'skill',importance:'core',optional:false,evidence_id:'E1'}],qualifications:[{id:'q1',requirement:'本科在读',kind:'student',optional:false,evidence_id:'E3'}],qualities:[{text:'沟通能力良好',evidence_id:'E4'}]}))
};return {jobs:result.jobs.map(j=>({...j,evidence:result.documents.find(d=>d.key===j.key)}))};}
function judgment(data){return {jobs:data.jobs.map(j=>({key:j.key,summary:'逐项核验',items:j.requirements.map(r=>({id:r.id,status:r.kind==='skill'?'met':'partial',resume_evidence_id:data.resume_evidence_options[0].id,reason:'有原文支持'})),qualifications:j.qualifications.map(q=>({id:q.id,status:'unknown',resume_evidence_id:'',reason:'需要确认在读身份'}))}))};}
const inputs=(selected,profiles)=>selected.map(d=>({key:d.key,title:d.title,jd:d.text,metadata:d.metadata,requirementExtraction:profiles[d.key].requirementExtraction}));

test('12 candidates take six extraction calls; judgments isolate jobs and never score duties',async()=>{
 const counts={extraction:0,judgment:0};
 const model={status:async()=>({model:'test'}),request:async(prompt,data)=>{
  assert.ok(data.jobs.length<=2);
  if(prompt===unifiedJdPrompt){counts.extraction++;assert.equal(data.resume,undefined);return extraction(data);}
  assert.equal(prompt,requirementJudgmentPrompt);counts.judgment++;return judgment(data);
 }};
 const api=createUnifiedJdExtraction({directory:await directory(),model});
 const profiles=await api.extract(docs),jobs=inputs(docs.slice(0,6),profiles),cache={};
 assert.equal(profiles.j0.skills[0].text,'熟悉Python或Java。');assert.equal(profiles.j0.education.length,1);
 await assessRequirementJobs({jobs,resume:'使用Python开发接口。',model,cache});
 assert.deepEqual(counts,{extraction:6,judgment:6});assert.equal(requirementCoverage(cache.j0).total,1);
 await api.extract(docs);await assessRequirementJobs({jobs,resume:'使用Python开发接口。',model,cache});
 assert.deepEqual(counts,{extraction:6,judgment:6});
 await assessRequirementJobs({jobs,resume:'使用Python开发接口。本科在读。',model,cache});
 assert.deepEqual(counts,{extraction:6,judgment:12});
});

test('source, metadata, title and model changes invalidate extraction; document keys can change',async()=>{
 let calls=0,modelName='test';const model={status:async()=>({model:modelName}),request:async(_,data)=>{calls++;return extraction(data);}};
 const api=createUnifiedJdExtraction({directory:await directory(),model});const d=docs[0];
 await api.extract([d]);await api.extract([{...d,key:'other'}]);assert.equal(calls,1);
 await api.extract([{...d,title:'正式岗'}]);await api.extract([{...d,metadata:{employment_type:'全职'}}]);
 await api.extract([{...d,text:d.text+'\nSQL优先。'}]);modelName='changed';await api.extract([d]);assert.equal(calls,5);
});

test('invalid JD retries alone, keeps its valid peer and never caches invalid evidence',async()=>{
 const seen=[],failed=[];const model={status:async()=>({model:'test'}),request:async(_,data)=>{
  seen.push(data.jobs.map(j=>j.key));const value=extraction(data);
  for(const j of value.jobs)if(j.key==='j1')j.requirements[0].evidence_id='E999';return value;
 }};
 const api=createUnifiedJdExtraction({directory:await directory(),model});
 const result=await api.extract(docs.slice(0,2),{isolateFailures:true,onFailure:f=>failed.push(f)});
 assert.deepEqual(seen,[['j0','j1'],['j1']]);assert.deepEqual(Object.keys(result),['j0']);assert.equal(failed[0].key,'j1');
 await api.extract([docs[0]]);assert.equal(seen.length,2);
});

test('stale source bundle cannot bypass requirement extraction or qualification verification',async()=>{
 const model={status:async()=>({model:'test'}),request:async(_,d)=>extraction(d)};
 const profiles=await createUnifiedJdExtraction({directory:await directory(),model}).extract([docs[0]]);
 const jobs=inputs([docs[0]],profiles);jobs[0].metadata={experience:'3–5年'};let calls=0;
 const check={request:async(prompt,data)=>{calls++;if(prompt===requirementPrompt)return {jobs:extraction(data).jobs};return judgment(data);}};
 // The fallback uses the established requirement API, without retrieval evidence options.
 check.request=async(prompt,data)=>{calls++;if(prompt===requirementPrompt)return {jobs:[{key:'j0',requirements:[],qualifications:[{id:'q1',kind:'experience',optional:false,requirement:'3–5年',evidence_id:data.jobs[0].evidence_options.at(-1).id}],qualities:[]}]};return judgment(data);};
 const cache={};await assessRequirementJobs({jobs,resume:'使用Python',model:check,cache});assert.equal(calls,2);assert.equal(cache.j0.qualifications[0].requirement,'3–5年');
});

test('missing or invalid qualification results cannot pass on capability evidence alone',async()=>{
 const model={status:async()=>({model:'test'}),request:async(_,d)=>extraction(d)};
 const profiles=await createUnifiedJdExtraction({directory:await directory(),model}).extract([docs[0]]);
 let calls=0;const cache={};
 await assert.rejects(assessRequirementJobs({jobs:inputs([docs[0]],profiles),resume:'使用Python',cache,model:{request:async(_,data)=>{calls++;const r=judgment(data);r.jobs[0].qualifications=[];return r;}}}),/1条岗位/);
 assert.equal(calls,2);assert.equal(requirementCoverage(cache.j0),null);
});

test('cancellation and network errors do not trigger automatic paid retries',async()=>{
 let calls=0;const controller=new AbortController();controller.abort();
 const api=createUnifiedJdExtraction({directory:await directory(),model:{status:async()=>({model:'test'}),request:async()=>{calls++;throw Error('network');}}});
 await assert.rejects(api.extract([docs[0]],{signal:controller.signal}));assert.equal(calls,0);
 await assert.rejects(api.extract([docs[0]],{isolateFailures:true}),/network/);assert.equal(calls,1);
});

test('a qualification cannot be marked met without a real resume citation',()=>{
 const jobs=[{key:'j',requirements:[],qualifications:[{id:'q1',kind:'education',optional:false}]}];
 const reply={jobs:[{key:'j',summary:'核验',items:[],qualifications:[{id:'q1',status:'met',resume_evidence_id:'',reason:'猜测学历符合'}]}]};
 assert.throws(()=>validateJudgments(reply,jobs,'本科在读'),/真实证据/);
});

test('joint judgment invalidates cached eligibility when title or model changes',async()=>{
 let calls=0,modelName='a';const model={status:async()=>({model:modelName}),request:async(prompt,data)=>{calls++;if(prompt===unifiedJdPrompt)return extraction(data);assert.equal(prompt,requirementJudgmentPrompt);return judgment(data);}};
 const api=createUnifiedJdExtraction({directory:await directory(),model});const cache={};
 const run=async ds=>{const profiles=await api.extract(ds);await assessRequirementJobs({jobs:inputs(ds,profiles),resume:'使用Python',model,cache});};
 await run([docs[0]]);assert.equal(calls,2);
 await run([{...docs[0],title:'正式工程师'}]);assert.equal(calls,4);
 modelName='b';await run([{...docs[0],title:'正式工程师'}]);assert.equal(calls,6);
});

test('model timeout records unknown usage once, never automatically retries',async()=>{
 const runtimeDir=await directory();let requests=0;
 const credentials={load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_API_KEY:'test-not-real',JOB_ASSISTANT_MODEL:'test'}),status:async()=>({configured:true,provider_id:'deepseek',model:'test'})};
 const model=createRecruiterModel({runtimeDir,credentials,fetcher:async(_url,{signal})=>{requests++;await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,100);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});});throw Error('not reached');}});
 await assert.rejects(model.request('test',{}, {timeoutMs:1}),/请求失败或中断/);assert.equal(requests,1);assert.equal((await model.status()).usage.unknown,1);
 await assert.rejects(model.request('test',{}, {timeoutMs:180001}),/超时设置无效/);assert.equal(requests,1);
});
