import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {typedFields,validateTypedExtraction,typedPersonalProfile,createTypedExtraction} from './matching_typed_extraction.mjs';
import {personalRetrievalTexts} from './resume_vector_matching.mjs';
import {coverageRankedJobs,coverageVersion,validateQualifications,validateJudgments} from './resume_requirement_coverage.mjs';
const empty=()=>Object.fromEntries(typedFields.map(f=>[f,[]]));
test('mixed sentence separates technical, education and qualities without deleting technical evidence',()=>{
 const text='本科以上，熟悉Python和MySQL，沟通能力良好。',doc={key:'j',kind:'jd',text};
 const value=validateTypedExtraction({documents:[{key:'j',...empty(),skills:['熟悉Python和MySQL'],education:['本科以上'],qualities:['沟通能力良好']}]},[doc]).j;
 assert.equal(value.skills[0].context,text.slice(0,-1));
 const query=personalRetrievalTexts(typedPersonalProfile(value));assert.deepEqual(query.skills,['熟悉Python和MySQL']);assert.ok(!JSON.stringify([query.skills,query.tasks]).includes('本科'));assert.deepEqual(query.qualifications,['本科以上']);assert.ok(!JSON.stringify(query).includes('沟通能力良好'));
});
test('negation and another person duties remain separate from positive retrieval',()=>{
 const text='我使用FastAPI开发接口。部署由同学负责，尚未学习Docker。',doc={key:'r',kind:'resume',text};
 const p=validateTypedExtraction({documents:[{key:'r',...empty(),skills:['使用FastAPI'],tasks:['我使用FastAPI开发接口'],limitations:['部署由同学负责','尚未学习Docker']}]},[doc]).r;
 assert.ok(!JSON.stringify(personalRetrievalTexts(typedPersonalProfile(p))).includes('Docker'));assert.equal(p.limitations.length,2);
});
test('duplicates are deduplicated while fabricated and incomplete spans are rejected; emoji offsets use UTF16',()=>{
 const doc={key:'a',kind:'jd',text:'😀熟悉Python'};
 const row={key:'a',...empty(),skills:['熟悉Python']};assert.equal(validateTypedExtraction({documents:[row]},[doc]).a.skills[0].start,2);
 assert.throws(()=>validateTypedExtraction({documents:[{...row,skills:['精通Python']}]},[doc]),/逐字/);
 assert.equal(validateTypedExtraction({documents:[{...row,skills:['熟悉Python','熟悉Python']}]},[doc]).a.skills.length,1);
 assert.throws(()=>validateTypedExtraction({documents:[{...row,education:undefined}]},[doc]),/字段/);
});
test('reviewed extraction cache tracks kind, source, model and UIE identity',async()=>{
 const root='E:/Codex/temp/20261127-typed-uie-matching/tests';await fs.mkdir(root,{recursive:true});const directory=path.join(await fs.mkdtemp(path.join(root,'typed-')),'new-cache');let calls=0;
 const model={status:async()=>({model:'test'}),request:async(_p,data)=>{calls++;return {documents:data.documents.map(d=>({key:d.key,...empty(),skills:[{evidence_id:d.evidence_options.find(e=>e.text.includes('Python')).id,polarity:'positive',subject:d.kind==='jd'?'requirement':'self',practice:d.kind==='jd'?'unspecified':'actual',responsibility:'unspecified'}]}))};}};
 const api=createTypedExtraction({directory,model}),doc={key:'a',kind:'jd',text:'熟悉Python'};
 await api.extract([doc]);await api.extract([{...doc,key:'another'}]);assert.equal(calls,1);
 await api.extract([{...doc,kind:'resume'}]);await api.extract([{...doc,text:'会Python'}]);assert.equal(calls,3);
});
test('qualification conflicts outrank no capability score and partial evidence breaks zero-met ties',()=>{
 const item=(status,kind='skill')=>({id:kind,kind,optional:false,status,jd_evidence:'JD',resume_evidence:status==='not_evidenced'?'':'证据'});
 const a=(items,qualifications)=>({version:coverageVersion,complete:true,qualificationsComplete:true,items,qualifications});
 const cache={senior:a([item('met')],[{status:'conflict'}]),unknown:a([item('met')],[{status:'unknown'}]),junior:a([item('partial')],[]),empty:a([item('not_evidenced')],[])};
 const ranked=coverageRankedJobs(['senior','unknown','empty','junior','unverified'].map((key,i)=>({key,rank:i+1})),cache);
 assert.deepEqual(ranked.map(j=>j.key),['junior','empty','unknown','senior','unverified']);assert.equal(ranked[0].ranking.probability,false);
 assert.equal(ranked[0].ranking.evidenceScore,.4);
});
test('education and generic qualities never enter capability denominator and require valid references',()=>{
 const jobs=[{key:'j',jd:'本科以上，沟通良好。'}];
 const response={jobs:[{key:'j',qualifications:[{id:'q1',kind:'education',optional:false,requirement:'本科以上',evidence_id:'E1'}],qualities:[{text:'沟通良好',evidence_id:'E1'}]}]};
 const c=validateQualifications(response,jobs).j;assert.equal(c.qualifications.length,1);assert.equal(c.qualities.length,1);
 response.jobs[0].qualifications[0].evidence_id='E2';assert.throws(()=>validateQualifications(response,jobs));
 const out=validateJudgments({jobs:[{key:'j',summary:'在读学历待确认',items:[],qualifications:[{id:'q1',status:'unknown',resume_evidence:'本科在读',reason:'不能认定已经取得学历'}]}]},[{key:'j',requirements:[],qualifications:c.qualifications}],'本科在读');
 assert.equal(out.j.qualifications[0].status,'unknown');assert.equal(out.j.items.length,0);
});

test('optional qualification preferences do not demote an eligible candidate',()=>{
 const base={version:coverageVersion,complete:true,qualificationsComplete:true,items:[],qualifications:[{status:'met',optional:false},{status:'unknown',optional:true}]};
 const ranked=coverageRankedJobs([{key:'preference',rank:2},{key:'hard',rank:1}],{preference:base,hard:{...base,qualifications:[{status:'unknown',optional:false}]}});
 assert.equal(ranked[0].key,'preference');assert.equal(ranked[0].ranking.tier,0);assert.equal(ranked[1].ranking.tier,1);
});
