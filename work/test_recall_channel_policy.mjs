import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {selectRecallChannels} from './recall_channel_policy.mjs';
import {matchVectorJobs} from './resume_vector_matching.mjs';
import {matchEvidenceJobs} from './matching_evidence_pipeline.mjs';

const profile={skills:[{name:'Python',evidence:'Python'}],projects:[{responsibility:'开发接口',evidence:'开发接口'}],qualifications:[{text:'本科在读',evidence:'本科在读'}]};
const jobs=['a','b','c'].map(key=>({key,description:'Python。开发接口。本科在读。'}));
const profiles=()=>Object.fromEntries(jobs.map(j=>[j.key,{skills:[{quote:'Python'}],tasks:[{quote:'开发接口'}],qualifications:[{text:'本科在读'}]}]));
const fakeEmbeddings=calls=>({model:'fixture',embed:async(texts)=>{calls.push(...texts);return {vectors:texts.map(()=>[1,0]),usage:{requests:0,input:0,estimate:0,unknown:0},encoded:0,reused:texts.length};}});
test('per-job policy isolates absent, blank, and unextracted qualifications',()=>{
 for(const missing of [undefined,[],['  ']]){
  const p=selectRecallChannels({query:{qualifications:['本科']},documents:[{key:'a',qualifications:['本科']},{key:'b',qualifications:missing}]});
  assert.equal(p.mode,'mixed');assert.equal(p.rows.a.mode,'triple');assert.equal(p.rows.b.mode,'dual');assert.deepEqual(p.missing_keys,['b']);
 }
 assert.equal(selectRecallChannels({query:{},documents:[{key:'a',qualifications:['本科']}]}).reason,'query_qualification_missing');
 assert.equal(selectRecallChannels({query:{qualifications:['本科']},documents:[]}).mode,'dual');
});
test('missing or invalid qualification only falls back its own row and uses normalized scores',async()=>{
 for(const missing of [[],[{text:'原文没有这句话'}],[{text:'   '}]]){
  const semanticProfiles=profiles();semanticProfiles.c.qualifications=missing;const calls=[];
  const adaptive=await matchVectorJobs({jobs,profile,semanticProfiles,embeddings:fakeEmbeddings(calls)});
  const dual=await matchVectorJobs({jobs,profile,semanticProfiles,embeddings:fakeEmbeddings([]),allowQualifications:false});
  assert.equal(adaptive.performance.channel_policy.mode,'mixed');assert(calls.includes('本科在读'));assert.equal(calls.filter(t=>t==='本科在读').length,3);
  const c=adaptive.ranked.find(j=>j.key==='c'),a=adaptive.ranked.find(j=>j.key==='a');assert.equal(c.retrieval.mode,'dual');assert.equal(a.retrieval.mode,'triple');assert.equal(c.retrieval.score,dual.ranked.find(j=>j.key==='c').retrieval.score);assert(!Object.hasOwn(c.retrieval.channels,'qualifications'));assert.equal(a.retrieval.available_channels.length,3);
 }
});
test('complete pool uses three rankings with a bounded normalized RRF score, never a probability',async()=>{
 const calls=[],result=await matchVectorJobs({jobs,profile,semanticProfiles:profiles(),embeddings:fakeEmbeddings(calls)});
 assert.equal(result.performance.channel_policy.mode,'triple');assert(calls.includes('本科在读'));
 assert(result.ranked.every(j=>Object.keys(j.retrieval.channels).length===3));
 assert.equal(result.ranked[0].retrieval.normalized_score,1);
 assert(result.ranked.every(j=>j.retrieval.normalized_score>=0&&j.retrieval.normalized_score<=1&&!j.retrieval.probability));
 const absent=await matchVectorJobs({jobs,profile:{...profile,qualifications:[]},semanticProfiles:profiles(),embeddings:fakeEmbeddings([])});
 assert.equal(absent.performance.channel_policy.mode,'dual');
});
test('same per-route ranks tie after normalization despite different raw sums',async()=>{
 const semanticProfiles=profiles();semanticProfiles.a.qualifications=[];
 // Skills/tasks: a first, b second. Qualifications: b first, c second.
 const result=await matchVectorJobs({jobs,profile,semanticProfiles,embeddings:fakeEmbeddings([])});
 const a=result.ranked.find(j=>j.key==='a'),b=result.ranked.find(j=>j.key==='b');
 assert(b.retrieval.raw_score>a.retrieval.raw_score);
 assert(a.retrieval.score>b.retrieval.score);
 assert(result.ranked.indexOf(a)<result.ranked.indexOf(b));
 const alone=await matchVectorJobs({jobs:[jobs[0]],profile,semanticProfiles,embeddings:fakeEmbeddings([])});
 const complete=await matchVectorJobs({jobs:[jobs[1]],profile,semanticProfiles,embeddings:fakeEmbeddings([])});
 assert.equal(alone.ranked[0].retrieval.score,complete.ranked[0].retrieval.score);
});
test('qualification below topK remains an available third route, not a missing field',async()=>{
 const result=await matchVectorJobs({jobs,profile,semanticProfiles:profiles(),perChannel:1,embeddings:fakeEmbeddings([])});
 assert.equal(result.ranked[0].retrieval.available_channels.length,3);
 // Different skill rank leaves b with a skill hit but no qualification hit.
 const ps=profiles();ps.b.skills=[{quote:'开发接口'}];ps.a.skills=[{quote:'Python'}];
 const emb={...fakeEmbeddings([]),embed:async texts=>({vectors:texts.map(t=>t==='Python'?[1,0]:[0,1]),usage:{requests:0,input:0,estimate:0,unknown:0},encoded:0,reused:texts.length})};
 const r=await matchVectorJobs({jobs,profile:{...profile,skills:[{name:'开发接口',evidence:'开发接口'}]},semanticProfiles:ps,perChannel:1,embeddings:emb});
 const b=r.ranked.find(j=>j.key==='b');assert(b);assert.equal(b.retrieval.mode,'triple');assert(!b.retrieval.channels.qualifications);assert.equal(b.retrieval.score,1/3);
});
test('refinement retains individual dual and triple modes and full qualification verification',async()=>{
 const root='E:/Codex/temp/2026-12-02-per-job-recall';await fs.mkdir(root,{recursive:true});
 const directory=await fs.mkdtemp(root+'/pipeline-'),candidateProfiles=profiles();candidateProfiles.b.qualifications=[];
 const item=id=>({evidence_id:id,polarity:'positive',subject:'requirement',practice:'unspecified',responsibility:'unspecified'});
 const model={status:async()=>({model:'fixture'}),request:async(_,data)=>{
  const evidence=d=>({skills:[item(d.evidence_options.find(x=>x.text.includes('Python')).id)],tasks:[item(d.evidence_options.find(x=>x.text.includes('开发接口')).id)],education:[{evidence_id:d.evidence_options.find(x=>x.text.includes('本科在读')).id}],experience:[],qualities:[],limitations:[]});
  if(data.documents)return {documents:data.documents.map(d=>{const e=evidence(d);for(const f of ['skills','tasks'])e[f]=e[f].map(s=>({...s,subject:'self',practice:'actual'}));return {key:d.key,...e};})};
  if(data.validation_error)throw Error(JSON.stringify(data.validation_error));
  return {jobs:data.jobs.map(d=>({key:d.key,evidence:evidence(d),requirements:[{id:'r1',requirement:'Python',kind:'skill',optional:false,evidence_id:d.evidence_options.find(x=>x.text.includes('Python')).id}],qualifications:[{id:'q1',requirement:'本科在读',kind:'student',optional:false,evidence_id:d.evidence_options.find(x=>x.text.includes('本科在读')).id}],qualities:[]}))};
 }};
 const result=await matchEvidenceJobs({jobs,resume:'Python。开发接口。本科在读。',model,embeddings:fakeEmbeddings([]),directory,candidateProfiles,candidateLimit:2});
 assert.equal(result.performance.channel_policy.qualification_missing,1);
 assert.equal(result.performance.refined_channel_policy.mode,'mixed');assert.equal(result.ranked.find(j=>j.key==='a').retrieval.mode,'triple');assert.equal(result.ranked.find(j=>j.key==='b').retrieval.mode,'dual');
 assert(result.ranked.every(j=>j.requirementExtraction.row.qualifications.length===1));
});
