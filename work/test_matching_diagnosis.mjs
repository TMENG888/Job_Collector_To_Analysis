import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {diagnoseMatchingResults,validateMatchingDiagnosis,normalizeMatchingFilters} from './matching_diagnosis.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {createCareerWorkspace} from './career_workspace.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {parseRecruiterJson} from './job-recruiter-model.mjs';
const root='E:/Codex/temp/20261126-matching-diagnosis';await fs.mkdir(root,{recursive:true});
function fixture(){const jobs=Array.from({length:8},(_,i)=>({key:'j'+i,rank:i+1,job_name:'AI应用开发',city:i<2?'广州':'深圳',experience:'1-3年',company:'测试公司'}));const coverage=Object.fromEntries(jobs.map(j=>[j.key,{version:'jd-shared-skills-v2',complete:true,requirementsComplete:false,items:[{id:'r1',optional:false,requirement:'Python',status:'met',jd_evidence:'Python',resume_evidence:'Python'},{id:'r2',optional:false,requirement:'向量检索',status:'not_evidenced',jd_evidence:'向量检索'}]}]));return {role:'智能体/大模型应用',run:{id:'run',status:'completed'},version:'resume-bm25-skills-v1',sourceRows:10,performance:{unique_rows:8},jobs,coverage,profile:{skills:[{name:'Python',evidence:'Python'}],projects:[]}};}
test('diagnosis contract is distinct from reading, cannot carry execution or external run IDs',()=>{
 const sem=validateRecognizedIntent({type:'matching_diagnosis',include_more:true},{message:'怎么就这几份，不太对口，还能找找吗'});assert.equal(sem.workspace_operation,'matching_diagnosis');assert.equal(sem.diagnosis_query.include_more,true);
 assert.throws(()=>validateMatchingDiagnosis({type:'matching_diagnosis',id:'other-session'}));assert.throws(()=>validateMatchingDiagnosis({type:'matching_diagnosis',action:'rematch'}));
 assert.equal(validateRecognizedIntent({type:'matching',operation:'matching_read'},{message:'看看原匹配结果'}).workspace_operation,'matching_read');
});
test('snapshot, dedup, candidates and display are distinct; incomplete requirements never give full matching scores',()=>{
 const d=diagnoseMatchingResults({result:fixture(),includeMore:true});assert.equal(d.inventory.snapshot_source_rows,10);assert.equal(d.inventory.duplicates_removed,2);assert.equal(d.inventory.candidate_count,8);assert.equal(d.presentation.actual_shown_count,null);assert.equal(d.requirements.pending,8);assert.equal(d.requirements.scorable,0);assert.equal(d.retrieval.all_snapshot_candidates_retained,true);assert.deepEqual(d.more_candidates.map(j=>j.key),['j3','j4']);assert.equal(d.evidence_gaps[0].jobs,8);
 const unrequested=diagnoseMatchingResults({result:fixture()});assert.equal(unrequested.more_candidates,null);assert.equal(unrequested.more_lookup.remaining_unshown,null);assert.equal(unrequested.more_lookup.remaining_after_reference,5);assert.equal(unrequested.more_lookup.requested,false);
});
test('filter attribution is a read-only counterfactual and keeps the same city normalization',()=>{
 const filters=normalizeMatchingFilters({}, {city:['广州']}),before=structuredClone(filters),d=diagnoseMatchingResults({result:fixture(),filters});assert.equal(d.filtering.after,2);assert.equal(d.filtering.removed,6);assert.equal(d.filtering.per_condition[0].additional_if_relaxed,6);assert.deepEqual(filters,before);
 const none=diagnoseMatchingResults({result:fixture(),filters:{city:['汕头']}});assert.equal(none.filtering.after,0);assert.equal(none.filtering.before,8);assert.ok(none.findings.includes('no_candidates_under_filters'));
});
test('stale profiles, limited retrieval and known preview have independent evidence',()=>{
 const r=fixture();r.profile_stale=true;r.jobs=r.jobs.slice(0,4);r.version='legacy-hybrid';const d=diagnoseMatchingResults({result:r,view:{runId:'run',filters:{},shownKeys:['j0','j1']},includeMore:true,currentProfile:{version:'v2',profile:r.profile}});assert.equal(d.profile.result_stale,true);assert.equal(d.retrieval.limited_to_top_candidates,true);assert.equal(d.presentation.actual_shown_count,2);assert.deepEqual(d.more_candidates.map(j=>j.key),['j2','j3']);
});
async function workspaceFixture(){const dir=await fs.mkdtemp(root+'/case-'),repository=createAssistantSessionStore(dir,{protect:async(_m,t)=>t}),id=randomUUID(),role='智能体/大模型应用';const record={id,title:'M10',created:Date.now(),updated:Date.now(),state:{filters:{},workspace:{matchingId:'run',matchingRole:role,matchingTargets:{[role]:{id:'run'}},actions:[],artifacts:[],matchingFilters:{city:['广州']}}},turns:[]};await repository.write(record);let toolCalls=0,modelCalls=0,mutations=0;
 const mutate=async()=>{mutations++;throw Error('must not mutate')};const options={repository,catalog:async()=>({roles:[{role,status:'ready'}]}),matching:{diagnosticSnapshot:async id=>{assert.equal(id,'run');toolCalls++;return {result:fixture(),currentProfile:{version:'v1',profile:fixture().profile}};},rematchProfile:mutate,start:mutate,message:mutate},training:{start:mutate},diagnosisModelFactory:()=>({request:async(_prompt,input)=>{modelCalls++;assert.ok(input.diagnostics[0].事实.some(s=>s.includes('筛选后2条')));return {answer:'当前有8条候选，广州条件下剩2条。任职要求未完整提取，不能断言是你能力不足。可以考虑是否放开地域。'};},status:async()=>({usage:{input:10,output:20,estimate:.001,unknown:0,requests:1}})})};return {id,repository,options,stats:()=>({toolCalls,modelCalls,mutations})};}
test('workspace diagnoses then explains, keeps state and never starts matching or collection',async()=>{
 const f=await workspaceFixture(),before=await f.repository.read(f.id),service=createCareerWorkspace(f.options);const message='怎么就这几份，有些不太对口，是我差太多还是你没岗位？还能找找吗？',sem=validateRecognizedIntent({type:'matching_diagnosis',include_more:true},{message});const turn=await service.run({conversationId:f.id,message},sem);
 assert.deepEqual(turn.trace.map(t=>t.tool),['diagnose_matching_results','explain_matching_diagnosis']);assert.match(turn.answer,/任职要求/);assert.equal(turn.usage.input,10);assert.deepEqual(f.stats(),{toolCalls:1,modelCalls:1,mutations:0});const after=await f.repository.read(f.id);assert.deepEqual(after.state.workspace,before.state.workspace);assert.equal(turn.context_domain,'matching');
});
test('missing direction never borrows another result, model failure preserves factual diagnosis',async()=>{
 const f=await workspaceFixture(),service=createCareerWorkspace({...f.options,diagnosisModelFactory:()=>({request:async()=>{throw Error('network')},status:async()=>({usage:{input:0,output:0,estimate:0,unknown:1,requests:1}})})});
 let turn=await service.run({conversationId:f.id,message:'后端为什么这么少'},{workspace_operation:'matching_diagnosis',diagnosis_query:{workspace_roles:['后端'],include_more:false}});assert.equal(f.stats().toolCalls,0);assert.match(turn.answer,/没有关联/);
 turn=await service.run({conversationId:f.id,message:'为什么少'},{workspace_operation:'matching_diagnosis',diagnosis_query:{}});assert.equal(turn.result.status,'partial');assert.match(turn.answer,/8 条候选/);assert.equal(turn.usage.unknown,1);assert.equal(f.stats().mutations,0);
});
test('only JSON string control-character escaping is repaired, without new model requests',()=>{
 const broken='{"answer":"第一段\n第二段"}';assert.throws(()=>parseRecruiterJson(broken));assert.equal(parseRecruiterJson(broken,{repairStringControls:true}).answer,'第一段\n第二段');
 assert.throws(()=>parseRecruiterJson('{"answer":"missing end',{repairStringControls:true}));
 assert.deepEqual(parseRecruiterJson('{"answer":"quote: \\"x\\""}',{repairStringControls:true}),{answer:'quote: "x"'});
});
