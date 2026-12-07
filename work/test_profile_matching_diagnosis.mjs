import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {readProfileDiagnosis,explainProfileDiagnosis,validateProfileDiagnosisReply,applyProfileDiagnosisReview} from './profile_matching_diagnosis.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createCareerWorkspace} from './career_workspace.mjs';

const root='E:/Codex/temp/20261130-m07-fix';await fs.mkdir(root,{recursive:true});
function fixture(){
  const s={key:'job',job:{key:'job',job_name:'Agent实习',company:'公司',description:'需要Python，负责工作流',city:'上海'},matches:[{skill:'Python',profile_quote:'用Python做过原型',jd_quote:'需要Python'}],gaps:[]};
  const g={profile_id:'p1',profile_version:'v1',result_id:'r1',target:{role:'智能体/大模型应用'},selected:[s],coverage:{job:{items:[{id:'a',status:'partial',requirement:'工作流',jd_evidence:'负责工作流',resume_evidence:'用Python做过原型',reason:'只做过原型'}]}}};
  const w={profileId:'p1',profileVersion:'v1',profileResults:{p1:[g]},actions:[],artifacts:[]};
  const calls=[];
  const matching={profileLibrary:{get:async(id,version)=>{calls.push([id,version]);return {profile_id:id,version,sources:[{kind:'document',text:'用Python做过原型'}],profile:{}};}}};
  return {w,g,matching,calls,query:{workspace_roles:[],include_more:false},resolveRole:async r=>r};
}
const answer='JD写“需要Python”，简历写“用Python做过原型”，有对应证据，但只做过原型，职责仅部分支持。没写不等于不会。';
const modelFactory=()=>({request:async(_p,input)=>input.candidates?{changes:[]}:{answer,job_keys:['job'],evidence_refs:input.diagnostics[0].candidates[0].evidence.filter(e=>answer.includes(e.quote)).map(e=>({id:e.id,quote:e.quote}))},status:async()=>({usage:{input:1,output:2,estimate:0,requests:1}})});
test('modern result requires no matchingId and retains both sides and partial status',async()=>{
  const f=fixture(),before=structuredClone(f.w),r=await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole);
  assert.equal(r.status,'ready');assert.equal(r.reports[0].stale,false);assert.equal(r.reports[0].candidates[0].requirements[0].status,'partial');
  assert.deepEqual(new Set(r.reports[0].candidates[0].evidence.map(e=>e.source)),new Set(['jd','resume']));assert.deepEqual(f.w,before);
});
test('modern result wins over unrelated legacy matchingId',async()=>{
  const f=fixture();f.w.matchingId='foreign';f.matching.result=()=>assert.fail('legacy read forbidden');
  const r=await explainProfileDiagnosis({...f,question:'为什么推荐',modelFactory});assert.equal(r.status,'ready');assert.equal(r.sources[0].profile_id,'p1');
});
test('historical met labels without real bilateral quotations are not treated as support',async()=>{
  const f=fixture();f.g.coverage.job.items.push({id:'language',status:'met',requirement:'中文熟练',jd_evidence:'中文熟练',resume_evidence:'简历为中文撰写',reason:'因此中文熟练'});
  f.g.coverage.job.qualifications=[{id:'degree',status:'met',requirement:'本科',jd_evidence:'本科',resume_evidence:'推断已毕业'}];
  f.g.selected[0].matches.push({skill:'Chinese',profile_quote:'简历为中文撰写',jd_quote:'中文熟练'});
  const before=structuredClone(f.w),r=await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole),candidate=r.reports[0].candidates[0];
  assert.equal(candidate.requirements[1].status,'not_evidenced');assert.equal(candidate.requirements[1].resume_evidence,undefined);
  assert.equal(candidate.requirements[2].status,'unknown');assert.equal(candidate.matches.length,1);assert.deepEqual(f.w,before);
});
test('selected profile and requested direction never borrow another profile or direction',async()=>{
  const f=fixture();f.w.profileId='p2';f.w.matchingId='foreign';assert.equal((await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole)).status,'clarification');
  f.w.profileId='p1';f.query.workspace_roles=['后端'];assert.equal((await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole)).status,'clarification');
});
test('selected newer version reads original version and flags stale without mutation',async()=>{
  const f=fixture();f.w.profileVersion='v2';const before=structuredClone(f.w),r=await explainProfileDiagnosis({...f,question:'为什么推荐',modelFactory});
  assert.equal(r.status,'partial');assert.match(r.message,/旧画像版本/);assert.deepEqual(f.calls,[['p1','v2'],['p1','v1']]);assert.deepEqual(f.w,before);
});
test('explicit historical selection uses that version rather than library current head',async()=>{
  const f=fixture();f.matching.profileLibrary.get=async(id,v)=>({profile_id:id,version:v,current_version:'v3',profile:{},sources:[]});
  const r=await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole);assert.equal(r.reports[0].stale,false);
});
test('missing original version and corrupt profile association cannot fall back to legacy',async()=>{
  const f=fixture();f.w.matchingId='legacy';f.g.profile_id='p2';assert.equal((await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole)).status,'unavailable');
  f.g.profile_id='p1';f.w.profileVersion='v2';f.matching.profileLibrary.get=async(id,v)=>{if(v==='v1')throw Error('missing');return {version:v};};assert.equal((await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole)).status,'unavailable');
});
test('legacy-only session continues unchanged; unselected modern results require selection',async()=>{
  const f=fixture();assert.equal(await readProfileDiagnosis({matchingId:'old'},f.query,f.matching,f.resolveRole),null);
  delete f.w.profileId;assert.equal((await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole)).status,'clarification');
});
test('empty saved recommendation is not reported as absent matching record',async()=>{
  const f=fixture();f.g.selected=[];const r=await explainProfileDiagnosis({...f,question:'为什么',modelFactory});assert.equal(r.status,'empty');assert.match(r.message,/已有匹配记录/);
});
test('citation and candidate validation rejects other jobs and fabricated quotes',async()=>{
  const f=fixture(),{reports}=await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole),ref=reports[0].candidates[0].evidence[0].id;
  assert.throws(()=>validateProfileDiagnosisReply({answer,job_keys:['other'],evidence_refs:[]},reports));
  assert.throws(()=>validateProfileDiagnosisReply({answer,job_keys:['job'],evidence_refs:['fake']},reports));
  assert.throws(()=>validateProfileDiagnosisReply({answer:'引用不存在',job_keys:['job'],evidence_refs:[{id:ref,quote:'用Python做过原型'}]},reports));
  assert.throws(()=>validateProfileDiagnosisReply({answer,job_keys:['job'],evidence_refs:[{id:ref,quote:'不存在的原文'}]},reports));
  assert.doesNotThrow(()=>validateProfileDiagnosisReply({answer,job_keys:['job'],evidence_refs:[{id:ref,quote:'Python做过原型'}]},reports));
  const short=validateProfileDiagnosisReply({answer:'简历写“Python做过原型”，只是原型经历。',job_keys:['job'],evidence_refs:[{id:ref,quote:'用Python做过原型'}]},reports);
  assert.equal(short.evidence_refs[0].quote,'Python做过原型');
});
test('model failure preserves existence of results and does not rematch',async()=>{
  const f=fixture();const r=await explainProfileDiagnosis({...f,question:'为什么',modelFactory:()=>({request:async()=>{throw Error('network');},status:async()=>({usage:{}})})});
  assert.equal(r.status,'partial');assert.match(r.message,/已找到/);assert.equal(r.steps[1].status,'failed');
});
test('support review can downgrade a mistaken judgment but never invent jobs or upgrade abilities',async()=>{
  const f=fixture(),{reports}=await readProfileDiagnosis(f.w,f.query,f.matching,f.resolveRole);
  assert.throws(()=>applyProfileDiagnosisReview({changes:[{job_key:'other',requirement_id:'a',status:'unknown',reason:'test'}]},reports));
  assert.throws(()=>applyProfileDiagnosisReview({changes:[{job_key:'job',requirement_id:'a',status:'met',reason:'test'}]},reports));
  applyProfileDiagnosisReview({changes:[{job_key:'job',requirement_id:'a',status:'not_evidenced',reason:'原文未证明相关能力'}]},reports);
  assert.equal(reports[0].candidates[0].requirements[0].status,'not_evidenced');assert.equal(f.g.coverage.job.items[0].status,'partial');
});
test('workspace routes real modern state through diagnosis and persists trace without changing results',async()=>{
  const f=fixture(),dir=await fs.mkdtemp(root+'/workspace-'),repository=createAssistantSessionStore(dir,{protect:async(_m,t)=>t}),id=randomUUID();
  await repository.write({id,title:'M07',created:Date.now(),updated:Date.now(),state:{workspace:f.w},turns:[]});
  const service=createCareerWorkspace({repository,matching:f.matching,catalog:async()=>({roles:[{role:'智能体/大模型应用',status:'ready'}]}),diagnosisModelFactory:modelFactory});
  const turn=await service.run({conversationId:id,message:'为什么推荐这份岗位'}, {workspace_operation:'matching_diagnosis',diagnosis_query:{}});
  assert.equal(turn.result.status,'ready');assert.equal(turn.answer,answer);assert.deepEqual(turn.trace.map(t=>t.tool),['read_profile_matching_results','review_profile_matching_evidence','explain_profile_matching_diagnosis']);
  assert.deepEqual((await repository.read(id)).state.workspace.profileResults,f.w.profileResults);
});
