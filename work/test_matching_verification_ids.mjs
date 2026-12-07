import test from 'node:test';import assert from 'node:assert/strict';
import {requestCareerVerification,careerVerificationPrompt} from './mixed-career-agent.mjs';
import {requirementJudgmentPrompt,qualificationReviewPrompt} from './resume_requirement_coverage.mjs';
test('production prompts have one evidence ID schema, not competing quotation schemas',()=>{
 assert(!careerVerificationPrompt.includes('"quote":'));assert(!careerVerificationPrompt.includes('"profile_quote":'));assert(careerVerificationPrompt.includes('"evidence_id":'));
 for(const p of [requirementJudgmentPrompt,qualificationReviewPrompt]){assert(!p.includes('id,status,resume_evidence,reason'));assert(p.includes('id,status,resume_evidence_id,reason'));}
});
test('after one repair an invalid candidate does not remove its valid peer',async()=>{
 let calls=0;const data={profile:'我用Python开发接口。',jobs:[{key:'good',description:'使用Python。'},{key:'bad',description:'使用Python。'}],target:{count:3},preferences:{}};
 const model={request:async(_,input)=>{calls++;return {selected:data.jobs.map(j=>({key:j.key,student:{status:'unknown',evidence_id:''},ownership:{status:'unknown',evidence_id:''},matches:[{skill:'Python',profile_evidence_id:input.profile_evidence_options[0].id,jd_evidence_id:j.key==='bad'?'E999':input.jobs[0].evidence_options[0].id}],gaps:[],reason:'有原文实践'})),limitation:''};}};
 const value=await requestCareerVerification(model,data);assert.equal(calls,2);assert.deepEqual(value.selected.map(s=>s.key),['good']);assert.equal(value._evidence_rejected[0].key,'bad');
});
test('selection sees only its own evidence IDs, not IDs from earlier extraction stages',async()=>{
 const data={profile:'会Python',jobs:[{key:'j',description:'需要Python',requirementExtraction:{evidenceOptions:[{id:'WRONG',text:'旧编号'}]},ranking:{version:'skill-eligibility-rank-v2',status:'needs_confirmation',unknown:[{id:'q1',evidence_id:'OLD',requirement:'学历待确认',status:'unknown'}]}}],target:{count:1},preferences:{}};
 const model={request:async(_p,input)=>{assert.equal(input.jobs[0].requirementExtraction,undefined);assert.equal(input.jobs[0].ranking.unknown[0].evidence_id,undefined);return {selected:[{key:'j',student:{status:'unknown',evidence_id:''},ownership:{status:'unknown',evidence_id:''},matches:[{skill:'Python',profile_evidence_id:input.profile_evidence_options[0].id,jd_evidence_id:input.jobs[0].evidence_options[0].id}],gaps:[],reason:'有证据'}],limitation:''};}};
 assert.equal((await requestCareerVerification(model,data)).selected.length,1);
});
import {profileMatchingEvidenceText} from './resume_matching_memory.mjs';
test('initial document retains education while incremental changes cannot resurrect deleted skills',()=>{
 const profile={summary:'接口开发',skills:[{name:'Python',evidence:'使用Python'}],projects:[]};
 const source={kind:'document',text:'本科在读，2027届。使用Python和Docker。'};
 assert.equal(profileMatchingEvidenceText({profile,sources:[source]}),source.text);
 assert(!profileMatchingEvidenceText({profile,sources:[source,{kind:'message',text:'Docker删除'}]}).includes('Docker'));
});
