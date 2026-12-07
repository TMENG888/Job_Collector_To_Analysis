import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
import {createFullJobIndex,loadFullJobProfiles,fullJobIndexVersion} from './matching_job_index.mjs';
import {createUieExtractor} from './matching_uie.mjs';
import {careerIndexNotice} from './mixed-career-agent.mjs';
const root='E:/Codex/temp/full-uie-index/tests';await fs.mkdir(root,{recursive:true});
async function fixture(){
 const dir=await fs.mkdtemp(root+'/run-'),modelDir=path.join(dir,'model');await fs.mkdir(modelDir);
 for(const f of ['config.json','vocab.txt','model.safetensors'])await fs.writeFile(path.join(modelDir,f),'fixture');await fs.writeFile(path.join(modelDir,'uie-domain.json'),'{}');
 const config={version:fullJobIndexVersion,directory:dir,modelDir:modelDir.split(path.sep).join('/')};await fs.writeFile(path.join(dir,'matching-job-index.json'),JSON.stringify(config));
 const identity=await createUieExtractor({directory:dir,modelDir,fields:['skills','tasks']}).signature();
 return {dir,modelDir,identity};
}
const profile=text=>({skills:[{text,start:0,end:text.length,score:.9}],tasks:[]});
test('all source jobs are attempted without legacy labels; exact duplicates share extraction; failures and empty spans are distinct',async()=>{
 const f=await fixture();let processed,encoded;
 const uie={signature:async()=>f.identity,extract:async docs=>{processed=docs;const profiles={},failures=[];for(const d of docs){if(d.text==='bad')failures.push({key:d.key,error:'bad document'});else profiles[d.key]=d.text==='empty'?{skills:[],tasks:[]}:profile(d.text);}return {profiles,failures};}};
 const embeddings={model:'fixture',identity:'vector1',embed:async texts=>{encoded=texts;return {identity:'vector1',usage:{},encoded:texts.length,reused:0};}};
 const jobs=['Python','Python','empty','bad'].map((description,i)=>({key:'j'+i,description,content_hash:'h'+i}));
 const b=createFullJobIndex({directory:f.dir,modelDir:f.modelDir,uie,embeddings});const result=await b.build({role:'role',jobs});assert.equal(processed.length,3);assert.equal(result.total,4);assert.equal(result.indexed,2);assert.equal(result.empty,1);assert.equal(result.failed,1);assert.deepEqual(encoded,['Python','Python']);
 const loaded=await loadFullJobProfiles({dataDir:f.dir,role:'role',jobs,embeddingIdentity:'vector1'});assert.deepEqual(Object.keys(loaded.profiles),['j0','j1']);
 const changed=await loadFullJobProfiles({dataDir:f.dir,role:'role',jobs:[{...jobs[0],description:'changed'},...jobs.slice(1),{key:'new',description:'new'}],embeddingIdentity:'vector1'});assert.equal(changed.counts.stale,1);assert.equal(changed.counts.missing,1);assert(!changed.profiles.j0);
 await assert.rejects(loadFullJobProfiles({dataDir:f.dir,role:'role',jobs,embeddingIdentity:'other'}),/版本变化/);
 await fs.writeFile(path.join(f.modelDir,'uie-domain.json'),'{"threshold":0.8}');await assert.rejects(loadFullJobProfiles({dataDir:f.dir,role:'role',jobs}),/版本变化/);
});
test('failed vector build preserves the last usable publication; cancellation is not success',async()=>{
 const f=await fixture(),jobs=[{key:'j',description:'Python'}],uie={signature:async()=>f.identity,extract:async docs=>({profiles:Object.fromEntries(docs.map(d=>[d.key,profile(d.text)]))})};
 const embeddings={model:'fixture',identity:'v',embed:async()=>({identity:'v',usage:{}})};await createFullJobIndex({directory:f.dir,modelDir:f.modelDir,uie,embeddings}).build({role:'role',jobs});
 await assert.rejects(createFullJobIndex({directory:f.dir,modelDir:f.modelDir,uie,embeddings:{embed:async()=>{throw Error('network');}}}).build({role:'role',jobs:[{key:'j',description:'Java'}]}),/network/);
 assert.equal((await loadFullJobProfiles({dataDir:f.dir,role:'role',jobs})).counts.indexed,1);
 const controller=new AbortController();controller.abort(Error('stopped'));await assert.rejects(createFullJobIndex({directory:f.dir,modelDir:f.modelDir,uie,embeddings}).build({role:'role',jobs,signal:controller.signal}),/stopped/);
});
test('coverage notice does not disguise empty UIE output as unprocessed jobs',()=>{
 const s=careerIndexNotice({index_coverage:{total:10,indexed:7,empty:1,failed:1,missing:1,stale:0}});assert.match(s,/空提取 1/);assert.match(s,/提取失败 1/);assert.match(s,/待处理 1/);
});
import {createResumeMatching} from './resume_matching.mjs';
import {vectorMatchingVersion} from './resume_vector_matching.mjs';
import {randomUUID} from 'node:crypto';
test('configured full index reaches matching even when every legacy label is absent',async()=>{
 const f=await fixture(),jobs=Array.from({length:13},(_,i)=>({key:'j'+i,description:'使用Python开发接口。'}));let legacyCalls=0;
 const embeddings={model:'fixture',identity:'v',embed:async texts=>({identity:'v',vectors:texts.map(()=>[1,0]),usage:{requests:0,input:0,estimate:0,unknown:0},encoded:0,reused:texts.length})};
 await createFullJobIndex({directory:f.dir,modelDir:f.modelDir,embeddings,uie:{signature:async()=>f.identity,extract:async docs=>({profiles:Object.fromEntries(docs.map(d=>[d.key,profile(d.text)]))})}}).build({role:'role',jobs});
 const evidence=d=>({skills:[{evidence_id:d.evidence_options[0].id,polarity:'positive',subject:d.kind==='jd'?'requirement':'self',practice:d.kind==='jd'?'unspecified':'actual',responsibility:'unspecified'}],tasks:[],education:[],experience:[],qualities:[],limitations:[]});
 const model={status:async()=>({model:'fixture',usage:{unknown:0,inFlight:false}}),request:async(_,data)=>data.jobs?{jobs:data.jobs.map(d=>({key:d.key,evidence:evidence(d),requirements:[{id:'r1',requirement:'使用Python开发接口',kind:'skill',importance:'core',optional:false,evidence_id:d.evidence_options[0].id}],qualifications:[],qualities:[]}))}:{documents:data.documents.map(d=>({key:d.key,...evidence(d)}))}};
 const service=createResumeMatching({directory:f.dir+'/matching',dataDir:f.dir,engine:vectorMatchingVersion,typedMatching:true,semanticProfiles:async()=>{legacyCalls++;throw Error('legacy labels must not be consulted');},modelFactory:()=>model,embeddingsFactory:()=>embeddings});
 const r=await service.retrieveCandidates({jobs,profile:{skills:[{name:'Python',evidence:'Python'}],projects:[]},role:'role',requestId:randomUUID()});assert.equal(legacyCalls,0);assert.equal(r.performance.index_coverage.indexed,13);assert.equal(r.performance.channel_rows.skills,13);assert.equal(r.performance.refined_channel_rows.skills,12);assert.equal(r.performance.recall_scope,'all-published-uie-index');assert.ok(jobs.some(j=>j.key===r.ranked[0].key));
});
import {matchHash} from './resume_matching_contract.mjs';
test('a corrupt UIE cached document is recorded without discarding a valid cached peer',async()=>{
 const f=await fixture();await fs.writeFile(path.join(f.modelDir,'uie-domain.json'),JSON.stringify({kind:'jd'}));
 const uie=createUieExtractor({directory:f.dir,modelDir:f.modelDir,fields:['skills','tasks']}),identity=await uie.signature();await fs.mkdir(path.join(f.dir,'uie'));
 for(const text of ['Python','Java'])await fs.writeFile(path.join(f.dir,'uie',matchHash(identity+'\njd\n'+text)+'.json'),JSON.stringify(profile(text==='Python'?'invented':text)));
 const result=await uie.extract([{key:'bad',kind:'jd',text:'Python'},{key:'good',kind:'jd',text:'Java'}],{isolateFailures:true});assert.deepEqual(Object.keys(result.profiles),['good']);assert.equal(result.failures[0].key,'bad');
});

