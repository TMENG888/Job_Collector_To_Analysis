import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {deflateSync} from 'node:zlib';
import {openSemanticStore,scanSemanticJobs,processSemanticBatch,readIndexedScores,sha,bindEmbeddingIdentity,remapEvidence} from './job_semantic_index.mjs';
import {redactClassifierText as redact} from './insight-classifier-input.mjs';
import {textcnnEngine} from './job_textcnn.mjs';
import {selectSemanticTrainingSamples,trainingSemanticVersion,semanticHash} from './training-semantic-recall.mjs';
import {assessAnnotationCandidates,assessTrainingLabels} from './insight-sampling.mjs';
const root='E:/Codex/temp/20261204-textcnn-incremental/tests';await fs.mkdir(root,{recursive:true});
const vector=(i)=>Array.from({length:8},(_,n)=>Number(i===n));
const span=(text,body)=>({text,start:body.indexOf(text),end:body.indexOf(text)+text.length,score:.99});
test('whole-JD redaction can remove an otherwise valid span; isolate the row without positive or negative attribution',async()=>{
 const original='熟练使用Python。链接https://example.com/详情，负责数据采集\n负责系统维护。';
 assert.equal(remapEvidence({skills:[span('熟练使用Python',original)],tasks:[span('负责数据采集',original)]},redact(original)),null);
 const valid=remapEvidence({skills:[span('熟练使用Python',original)],tasks:[span('负责系统维护',original)]},redact(original));
 assert.equal(redact(original).slice(valid.tasks[0].start,valid.tasks[0].end),'负责系统维护');
 const f=await fixture(2);try{
  await scanSemanticJobs(f);await processSemanticBatch({...f,force:true});
  const row=f.store.db.prepare('select profile from jobs where key=?').get('k0'),p=JSON.parse(row.profile);
  p.tasks.push(span('负责数据采集',original));
  f.store.db.prepare('update jobs set profile=? where key=?').run(JSON.stringify(p),'k0');
  const result=await readIndexedScores({...f,rows:f.rows,query:{skills:['技能'],tasks:['职责']},allowCompute:true});
  assert.equal(result.ready,true);assert.equal(result.coverage.evidenceUnavailable,1);assert.equal(result.coverage.indexed,1);assert.deepEqual(result.ranked.map(r=>r.id),['k1']);assert.match(result.message,/未判为负例/);
 }finally{f.store.close();}
});
async function fixture(n){
 const dir=await fs.mkdtemp(path.join(root,'run-')),sourceDatabase=path.join(dir,'source.sqlite'),profileDatabase=path.join(dir,'profiles.sqlite');
 const source=new DatabaseSync(sourceDatabase);source.exec('create table jobs(job_key text primary key,content_hash text,raw text)');
 const profiles=new DatabaseSync(profileDatabase);profiles.exec('create table metadata(key text primary key,value text); create table jobs(job_key text primary key,content_hash text,body_hash text,source_hash text); create table documents(source_hash text primary key,status text,profile blob,updated_at text)');
 const modelIdentity=textcnnEngine+':test';profiles.prepare('insert into metadata values(?,?)').run('identity',modelIdentity);const rows=[];
 source.exec('BEGIN');profiles.exec('BEGIN');
 for(let i=0;i<n;i++){
  const key='k'+i,skills='熟练使用Python开发网络采集程序'+i,tasks='负责设计维护网络采集系统并完成数据清洗入库'+i,body=`岗位职责：${tasks}。任职要求：${skills}。对系统性能稳定性进行分析改进，完成代码评审、异常排查、技术文档编写并与业务团队对接具体数据交付需求。`,content_hash=sha(body);
  const p={version:textcnnEngine,model_identity:modelIdentity,skills:[span(skills,body)],tasks:[span(tasks,body)],education:[]};
  source.prepare('insert into jobs values(?,?,?)').run(key,content_hash,JSON.stringify({job_name:'开发岗',job_description:body}));profiles.prepare('insert into jobs values(?,?,?,?)').run(key,content_hash,sha(body),key);profiles.prepare('insert into documents values(?,?,?,?)').run(key,'ready',deflateSync(JSON.stringify(p)),new Date().toISOString());
  rows.push({id:key,source_key:key,title:'开发岗',body,content_hash});
 }
 source.exec('COMMIT');profiles.exec('COMMIT');profiles.close();source.close();
 const store=openSemanticStore(path.join(dir,'vectors'));const embeddings={identity:'embedding-test-v1',async embed(texts,{textType}){const vectors=texts.map(t=>{const cached=store.cache.get({identity:this.identity,textType,text:t});const v=cached?.vector||vector(t.includes('维护')||t==='职责'?1:0);store.cache.set({identity:this.identity,textType,text:t,vector:v});return v;});return {vectors,usage:{requests:texts.length?1:0,input:0,estimate:0,unknown:0}};}};
 return {dir,sourceDatabase,extractorConfig:{profileDatabase},modelIdentity,store,embeddings,rows};
}
test('1001 jobs: first batch exactly 1000, tail waits then flushes; full-library scores reuse cache',async()=>{
 const f=await fixture(1001);try{
  bindEmbeddingIdentity(f.store,f.embeddings.identity);await scanSemanticJobs(f);
  const one=await processSemanticBatch({...f,tailAfterMs:300000});assert.equal(one.processed,1000);assert.equal(one.selected,1000);
  assert.equal((await processSemanticBatch({...f,tailAfterMs:300000})).processed,0);
  const tail=await processSemanticBatch({...f,force:true});assert.equal(tail.processed,1);
  const missingQuery=await readIndexedScores({...f,query:{skills:['技能'],tasks:['职责']},rows:f.rows,allowCompute:false});assert.equal(missingQuery.status,'needs_query_embedding');
  const prepared=await readIndexedScores({...f,query:{skills:['技能'],tasks:['职责']},rows:f.rows,allowCompute:true});assert.equal(prepared.ready,true);assert.equal(prepared.ranked.length,1001);
  f.embeddings.embed=()=>{throw Error('Read-only preview must not request API');};
  assert.equal((await readIndexedScores({...f,query:{skills:['技能'],tasks:['职责']},rows:f.rows,allowCompute:false})).ranked.length,1001);
 }finally{f.store.close();}
});
test('changed/deleted jobs and model version invalidate index rather than reuse old candidates',async()=>{
 const f=await fixture(2);try{bindEmbeddingIdentity(f.store,f.embeddings.identity);await scanSemanticJobs(f);await processSemanticBatch({...f,force:true});
  const db=new DatabaseSync(f.sourceDatabase);db.prepare('update jobs set content_hash=? where job_key=?').run('changed','k0');db.prepare('delete from jobs where job_key=?').run('k1');db.close();
  const scan=await scanSemanticJobs(f);assert.equal(scan.changed,2);assert.equal(f.store.status().jobs.pending,1);assert.equal(f.store.db.prepare('select count(*) n from jobs').get().n,1);
  const r=await readIndexedScores({...f,rows:[{...f.rows[0],content_hash:'changed'}],query:{skills:['技能'],tasks:['职责']},allowCompute:true});assert.equal(r.ready,false);assert.equal(r.coverage.pending,1);assert.equal(r.ranked.length,0);
  bindEmbeddingIdentity(f.store,'new-model');assert.equal(f.store.meta('embedding_identity'),'new-model');
  assert.equal(f.store.cache.get({identity:'new-model',textType:'query',text:'技能'}),null);
 }finally{f.store.close();}
});
test('annotation gate is 143 source-bound positives inside 500 rows; training still requires 125 real labels',()=>{
 const schema={retrieval:{skill_keywords:['Python'],duty_keywords:['网络采集']}};
 const rows=Array.from({length:600},(_,i)=>{const body=`技能：Python。职责：网络采集${i}。项目编号${i}。`+'负责业务数据处理和系统开发维护，完成质量检查和技术文档整理。'.repeat(3);return {id:'r'+i,title:'岗位',body};});
 const base={ready:true,policyIdentity:'p',schemaIdentity:semanticHash(schema),uieIdentity:'textcnn',embeddingIdentity:'emb',threshold:.36};
 function recall(n){return {...base,ranked:rows.map((r,i)=>({id:r.id,semanticRetrieval:{version:trainingSemanticVersion,...base,sourceHash:semanticHash(r.body),score:i<n?1:0,channels:{skills:i<n?1:0,tasks:i<n?1:0},evidence:{skills:[span('Python',r.body)],tasks:[span('网络采集'+i,r.body)]}}}))};}
 for(const n of [142,143]){const r=recall(n),selected=selectSemanticTrainingSamples(rows,r,500),gate=assessAnnotationCandidates(selected.samples,{schema,recall:r});assert.equal(gate.ready,n===143);assert.equal(gate.suspectedPositive,n);}
 const repeated=recall(200);for(const r of repeated.ranked)r.semanticRetrieval.evidence.tasks=[span('网络采集',rows.find(x=>x.id===r.id).body)];
 assert.equal(assessAnnotationCandidates(selectSemanticTrainingSamples(rows,repeated,500).samples,{schema,recall:repeated}).ready,false);
 assert.equal(assessTrainingLabels([...Array(124).fill({label:'include'}),...Array(376).fill({label:'exclude'})],500).ready,false);
 assert.equal(assessTrainingLabels([...Array(125).fill({label:'include'}),...Array(375).fill({label:'exclude'})],500).ready,true);
});
test('missing duty vector may be pruned only with a complete-channel upper bound below the threshold',async()=>{
 const f=await fixture(1);try{await scanSemanticJobs(f);await processSemanticBatch({...f,force:true});
  const p=JSON.parse(f.store.db.prepare('select profile from jobs').get().profile);
  f.store.db.prepare("delete from vectors where type='document' and id=?").run((await import('./job_semantic_index.mjs')).vectorKey({identity:f.embeddings.identity,textType:'document',text:p.tasks[0].text}));
  f.store.cache.set({identity:f.embeddings.identity,textType:'query',text:'无关技能',vector:vector(2)});f.store.cache.set({identity:f.embeddings.identity,textType:'query',text:'职责',vector:vector(1)});
  const excluded=await readIndexedScores({...f,query:{skills:['无关技能'],tasks:['职责']},rows:f.rows,allowCompute:false});assert.equal(excluded.ready,true);assert.equal(excluded.coverage.excludedByUpperBound,1);assert.equal(excluded.ranked.length,0);
  const possible=await readIndexedScores({...f,query:{skills:['技能'],tasks:['职责']},rows:f.rows,allowCompute:true});assert.equal(possible.ready,false);assert.equal(possible.coverage.pending,1);
 }finally{f.store.close();}
});
