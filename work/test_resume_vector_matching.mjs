import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createResumeMatching} from './resume_matching.mjs';
import {vectorMatchingVersion} from './resume_vector_matching.mjs';
import {diagnoseMatchingResults,matchingDiagnosisEvidence} from './matching_diagnosis.mjs';
import {matchVectorJobs,personalRetrievalTexts,jdRetrievalTexts,cosine} from './resume_vector_matching.mjs';
import {createMatchingEmbeddings,validateEmbeddingResponse,embeddingUsage} from './matching_embeddings.mjs';
import {coverageRankedJobs,requirementCoverage,coverageVersion,validateRequirements} from './resume_requirement_coverage.mjs';
import {validateExtraction,semanticEvidence,semanticRowKey} from './insight-semantic-contract.mjs';
const root='E:/Codex/temp/20261127-profile-vector-matching/tests';await fs.mkdir(root,{recursive:true});
const vector=n=>Array.from({length:8},(_,i)=>i===n?1:0);
const profile={skills:[{name:'Playwright',evidence:'曾使用Playwright'}],projects:[{responsibility:'参与采集',evidence:'曾负责采集和调度'}]};
test('current assertions do not restore deleted duties or normalize technical names',()=>{
  assert.deepEqual(personalRetrievalTexts(profile),{skills:['Playwright'],tasks:['参与采集']});
  assert.deepEqual(jdRetrievalTexts({description:'使用浏览器自动化。协助维护服务'},{skills:[{name:'Playwright',quote:'使用浏览器自动化'},{name:'假引用',quote:'精通Python'}],tasks:[{quote:'协助维护服务'}]}),{skills:['使用浏览器自动化'],tasks:['协助维护服务']});
});
test('only skills select candidates; duties do not affect retrieval or emit a fit percentage',async()=>{
  const jobs=[{key:'a',description:'技能A；职责A'},{key:'b',description:'技能B；职责B'},{key:'missing',description:'没有标注'}];
  const semanticProfiles=Object.fromEntries(jobs.slice(0,2).map(j=>[j.key,{skills:[{quote:j.description.split('；')[0]}],tasks:[{quote:j.description.split('；')[1]}]}]));
  const map={Playwright:vector(0),'参与采集':vector(1),'技能A':vector(0),'职责A':vector(2),'技能B':vector(2),'职责B':vector(1)};
  const calls=[],embeddings={model:'test',embed:async(texts,options)=>{calls.push(options.textType);return {vectors:texts.map(t=>map[t]),usage:{requests:1,input:1,estimate:0,unknown:0},reused:0,encoded:texts.length};}};
  const out=await matchVectorJobs({jobs,profile,semanticProfiles,embeddings,perChannel:1});
  assert.deepEqual(new Set(out.ranked.map(j=>j.key)),new Set(['a']));assert.equal(out.performance.unindexed_rows,1);
  assert.deepEqual(calls,['document','query']);assert.equal(out.ranked[0].skill_percentage,undefined);assert.equal(out.ranked[0].rerank_score,undefined);
  assert.equal(out.ranked[0].retrieval.probability,false);
  await assert.rejects(()=>matchVectorJobs({jobs,profile,embeddings}),/技能原文/);
});
test('vector response ordering, missing indices, duplicates and zero vectors are validated',()=>{
  assert.deepEqual(validateEmbeddingResponse({output:{embeddings:[{index:0,embedding:vector(0)}]}},1),[vector(0)]);
  assert.throws(()=>validateEmbeddingResponse({output:{embeddings:[{index:1,text_index:0,embedding:vector(0)}]}},1));
  assert.deepEqual(validateEmbeddingResponse({output:{embeddings:[{text_index:1,embedding:vector(1)},{text_index:0,embedding:vector(0)}]}},2),[vector(0),vector(1)]);
  for(const rows of [[{text_index:0,embedding:vector(0)},{text_index:0,embedding:vector(0)}],[{text_index:0,embedding:Array(8).fill(0)}],[{text_index:0,embedding:[NaN,...vector(0)]}]])assert.throws(()=>validateEmbeddingResponse({output:{embeddings:rows}},rows.length));
  assert.throws(()=>cosine([1,2],[1]));assert.throws(()=>cosine([0],[0]));
});
test('embeddings cache exact texts; changed model or query type cannot reuse documents',async()=>{
  const directory=await fs.mkdtemp(path.join(root,'cache-'));let requests=0;
  const args={directory,credentials:{load:async()=>'test-only'},fetcher:async(url,init)=>{requests++;const texts=JSON.parse(init.body).input.texts;return {ok:true,json:async()=>({usage:{total_tokens:12},output:{embeddings:texts.map((t,i)=>({text_index:i,embedding:vector(0)}))}})};}};
  const client=createMatchingEmbeddings(args);
  const first=await client.embed(['Python','Python']);assert.equal(first.encoded,1);
  assert.equal((await client.embed(['Python'])).usage.requests,0);
  await client.embed(['Python'],{textType:'query'});
  await createMatchingEmbeddings({...args,model:'new-model'}).embed(['Python']);assert.equal(requests,3);
  const usage=await embeddingUsage(path.join(directory,'usage'));assert.equal(usage.requests,3);assert.equal(usage.input,36);assert.equal(usage.inFlight,false);
});
test('network failure records unknown cost and does not retry',async()=>{
  const directory=await fs.mkdtemp(path.join(root,'failure-'));let calls=0;
  const client=createMatchingEmbeddings({directory,credentials:{load:async()=>'test-only'},fetcher:async()=>{calls++;throw Error('network');}});
  await assert.rejects(()=>client.embed(['Python']),/用量可能未知/);assert.equal(calls,1);
  assert.equal((await embeddingUsage(path.join(directory,'usage'))).unknown,1);
});
test('training extraction persists original skill and duty texts with evidence IDs',()=>{
  const raw={job_name:'采集开发',job_description:'了解Python。参与维护采集服务'};
  const rows=validateExtraction({jobs:[{id:'a',skills:[{name:'Python',evidence_id:'E1',optional:false,alternative_group:''}],tasks:[{name:'采集维护',evidence_id:'E2'}],requirements_complete:true,unresolved_requirements:[]}]},[{id:'a',key:semanticRowKey(raw),options:semanticEvidence(raw)}]).rows;
  assert.deepEqual(rows[0].retrieval_texts,{version:'jd-source-texts-v1',skills:['了解Python'],tasks:['参与维护采集服务']});assert.equal(rows[0].skills[0].evidence_id,'E1');
});
test('complete JD requirement verification outranks vector rank, unverified candidates have no percentage',()=>{
  const item=(id,status)=>({id,kind:'skill',optional:false,status,jd_evidence:'JD',resume_evidence:status==='not_evidenced'?'':'resume'});
  const coverage={a:{version:coverageVersion,complete:true,items:[item('r1','met'),item('r2','not_evidenced')]},b:{version:coverageVersion,complete:true,items:[item('r1','met'),item('r2','met')]}};
  assert.deepEqual(coverageRankedJobs([{key:'a',rank:1},{key:'c',rank:2},{key:'b',rank:3}],coverage).map(j=>j.key),['b','a','c']);assert.equal(requirementCoverage(coverage.a).percentage,50);assert.equal(requirementCoverage(coverage.c),null);
});
test('JD evidence IDs preserve Markdown and cannot reference another job',()=>{
  const jobs=[{key:'a',jd:'要求：**Python**开发。\n参与维护。'}];
  const valid={jobs:[{key:'a',qualifications:[],qualities:[],requirements:[{id:'r1',requirement:'Python开发',kind:'skill',optional:false,evidence_id:'E1'}]}]};
  assert.equal(validateRequirements(valid,jobs).a[0].jd_evidence,'要求：**Python**开发。');
  valid.jobs[0].requirements[0].evidence_id='E999';assert.throws(()=>validateRequirements(valid,jobs),/原文/);
});
test('diagnosis distinguishes unindexed jobs from an empty market or weak personal skills',()=>{
  const d=diagnoseMatchingResults({result:{role:'智能体',version:vectorMatchingVersion,sourceRows:100,jobs:[],coverage:{},performance:{indexed_rows:8,unindexed_rows:92}}});
  assert.ok(d.findings.includes('semantic_index_incomplete'));assert.equal(d.retrieval.unindexed_rows,92);assert.match(matchingDiagnosisEvidence(d).事实.join('\n'),/另92条未进入向量召回/);
});
for(const typedMatching of [false,true])test(`matching service uses cloud retrieval and full JD verification; typed=${typedMatching}`,async()=>{
  const directory=await fs.mkdtemp(path.join(root,'service-'));
  const resume='使用Python开发网页采集脚本，实现断点续跑和数据清洗，参与维护服务，并使用MySQL保存数据。';
  const p={target_role:'爬虫',summary:'参与采集',skills:[{name:'Python',evidence:'使用Python开发网页采集脚本'}],projects:[{name:'采集',responsibility:'参与维护服务',evidence:'参与维护服务'}],business_experience:[],query_facets:['采集','开发','维护','数据'],matching_query:'Python采集',unknowns:[]};
  const job={key:'j1',job_name:'采集实习生',description:'掌握Python；参与维护服务',company:'测试公司'};
  const stages=[];
  const service=createResumeMatching({directory,typedMatching,engine:vectorMatchingVersion,store:{load:async()=>({roleSnapshots:{爬虫:{jobs:[{key:'j1'}]}},jobs:[job],report:{revision:'test'}})},catalog:async()=>({roles:[{role:'爬虫',status:'ready'}]}),semanticProfiles:async()=>({j1:{skills:[{quote:'掌握Python'}],tasks:[{quote:'参与维护服务'}]}}),compute:async()=>{throw Error('不应调用本地重排');},embeddingsFactory:()=>({model:'test',embed:async texts=>({vectors:texts.map(()=>vector(0)),usage:{requests:0,input:0,estimate:0,unknown:0},reused:texts.length,encoded:0})}),modelFactory:()=>({status:async()=>({configured:true,model:'test',usage:{requests:0,input:0,output:0,estimate:0,unknown:0}}),request:async(prompt,data)=>{stages.push(prompt);if(data.documents)return {documents:data.documents.map(d=>({key:d.key,skills:[{evidence_id:d.evidence_options.find(e=>e.text.includes('Python')).id,polarity:'positive',subject:d.kind==='jd'?'requirement':'self',practice:d.kind==='jd'?'unspecified':'actual',responsibility:'unspecified'}],tasks:[{evidence_id:d.evidence_options.find(e=>e.text.includes('参与维护服务')).id,polarity:'positive',subject:d.kind==='jd'?'requirement':'self',practice:d.kind==='jd'?'unspecified':'actual',responsibility:'participated'}],education:[],experience:[],qualities:[],limitations:[]}))};if(data.resume&&!data.jobs)return structuredClone(p);if(data.jobs?.[0]?.kind==='jd')return {documents:data.jobs.map(d=>({key:d.key,skills:[{evidence_id:d.evidence_options[0].id,polarity:'positive',subject:'requirement',practice:'unspecified',responsibility:'unspecified'}],tasks:[],education:[],experience:[],qualities:[],limitations:[]})),jobs:data.jobs.map(d=>({key:d.key,evidence:{skills:[{evidence_id:d.evidence_options[0].id,polarity:'positive',subject:'requirement',practice:'unspecified',responsibility:'unspecified'}],tasks:[],education:[],experience:[],qualities:[],limitations:[]},qualifications:[],qualities:[],requirements:[{id:'r1',requirement:'Python开发',kind:'skill',optional:false,evidence_id:'E1'}]}))};if(prompt.includes('岗位要求分类抽取器'))return {jobs:[{key:'j1',qualifications:[],qualities:[],requirements:[{id:'r1',requirement:'Python开发',kind:'skill',optional:false,evidence_id:'E1'}]}]};return {jobs:[{key:'j1',qualifications:[],summary:'有Python证据',items:[{id:'r1',status:'met',resume_evidence:'Python',reason:'当前画像有Python实践'}]}]};}})});
  const run=await service.start({role:'爬虫',resume,requestId:randomUUID(),shareConfirmed:true});
  for(let i=0;i<200&&(await service.status()).busy;i++)await new Promise(r=>setTimeout(r,10));
  const result=await service.result(run.id);assert.equal(result.version,vectorMatchingVersion);assert.equal(result.coverage.j1.complete,true);assert.equal(result.performance.engine,vectorMatchingVersion);assert.equal(result.jobs[0].retrieval.probability,false);assert.equal(stages.length,typedMatching?4:3);if(typedMatching){assert.equal(result.performance.extraction_source,'deepseek-unified-jd');assert.equal(result.performance.resume_fields.skills,1);assert.equal(result.performance.unindexed_rows,0);}
});
