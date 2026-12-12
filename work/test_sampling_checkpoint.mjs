import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createInsightSupervised} from './insight-supervised.mjs';
import {validateAnnotationSchema,schemaHash} from './insight-annotation-schema.mjs';
import {semanticHash,trainingSemanticVersion} from './training-semantic-recall.mjs';

async function fixture(){
 const root='E:/Codex/temp/20261212-sampling-checkpoint';await fs.mkdir(root,{recursive:true});const directory=await fs.mkdtemp(root+'/case-');
 const role='接口开发',example={title:role,duties:'负责接口开发',reason:'开发交付'};
 let schema=validateAnnotationSchema({schema_version:'job-annotation-schema-v2',role,definition:'开发和维护接口',classification:{include:['接口开发'],exclude:['销售'],review:['信息不足'],positive_examples:[example,example],negative_examples:[example,example]},semantics:Object.fromEntries(['skills','tasks'].map(k=>[k,{definition:k,include:['原文'],exclude:['推测'],normalization:[]}])),retrieval:{skill_keywords:['Python'],title_keywords:[role,'应用研发'],duty_keywords:['接口开发','应用维护'],adjacent_keywords:[]}},role);
 const semantic={index:1,extractor:'textcnn-test',embedding:'embedding-test',policy:'policy-test',threshold:.36};let revision=1,reads=0,recalls=0,requests=0,ready=true;
 const raw=Array.from({length:600},(_,i)=>({knowledge_key:'P'+i,job_name:role+i,company_name:'公司'+i,job_description:`岗位职责：负责接口开发、应用维护与质量保障，完成编号${i}项目上线交付，建立日志排查流程。任职要求：熟悉Python，掌握数据库及自动化技术，能够独立分析需求并开展方案设计和测试工作。`}));
 const options={directory,sourceRevision:async()=>revision,schemas:{resolve:async()=>({id:'schema',schema,sha256:schemaHash(schema)})},credentials:{load:async()=>'fixture-key',status:async()=>({configured:true})},
  readRows:async()=>{reads++;return {rows:raw,total:raw.length};},requestDelayMs:0,requestConcurrency:1,
  semanticRecall:{identity:async()=>({...semantic}),recall:async({rows})=>{recalls++;const base={ready,status:ready?'ready':'index_processing',indexRevision:semantic.index,policyIdentity:semantic.policy,schemaIdentity:semanticHash(schema),uieIdentity:semantic.extractor,embeddingIdentity:semantic.embedding,threshold:semantic.threshold,usage:{input:123,output:0,requests:1,estimate:.01}};const span=(text,body)=>({text,start:body.indexOf(text),end:body.indexOf(text)+text.length,score:.99});return {...base,ranked:rows.map(r=>({id:r.id,semanticRetrieval:{...base,version:trainingSemanticVersion,sourceHash:semanticHash(r.body),score:1,channels:{skills:1,tasks:1},evidence:{skills:[span('Python',r.body)],tasks:[span(r.body.match(/编号\d+项目/)[0],r.body)]}}}))};}},
  fetcher:async()=>{requests++;return {ok:false,status:401};}};
 const service=()=>createInsightSupervised(directory,options);
 const prepare=s=>s.prepareSampling('kb://all',role,500,{trainingScope:'all',confirmed:true});
 return {directory,role,semantic,options,service,prepare,stats:()=>({reads,recalls,requests}),changeSource:()=>{revision++;raw.shift();},changeSchema:()=>{schema={...schema,definition:schema.definition+'新规范'};},setReady:v=>{ready=v;}};
}
async function settled(service,id){for(let i=0;i<200;i++){const run=await service.run(id);if(!run.settling)return run;await new Promise(r=>setTimeout(r,20));}throw Error('run did not settle');}

test('restart and preparation-to-label handoff reuse the persisted 500 samples without another library read or recall',async()=>{
 const f=await fixture(),first=await f.prepare(f.service());assert(first.canStart);assert.equal(first.samplingCheckpoint.status,'saved');
 const restarted=f.service(),second=await f.prepare(restarted);assert.equal(second.samplingCheckpoint.status,'reused');assert.equal(second.paidRequests,0);assert.equal(second.semanticRecall.usage.input,0);assert.equal(second.poolRows,600);assert.equal(second.scopeRevision,first.scopeRevision);
 const file=(await fs.readdir(path.join(f.directory,'sampling-preparations')))[0],checkpoint=JSON.parse(await fs.readFile(path.join(f.directory,'sampling-preparations',file),'utf8'));
 const run=await restarted.start({inputFile:'kb://all',role:f.role,trainingScope:'all'}),result=await settled(restarted,run.id);assert.equal(result.status,'failed');assert.equal(result.samplingCheckpoint.status,'reused');
 const selection=JSON.parse(await fs.readFile(path.join(f.directory,run.id,'sampling.json'),'utf8'));
 assert.deepEqual(selection.samples,checkpoint.payload.selected.samples);assert.deepEqual(f.stats(),{reads:1,recalls:1,requests:1});
});

test('source edits/deletions, schema, index and model/policy changes invalidate the checkpoint independently',async()=>{
 const f=await fixture();await f.prepare(f.service());
 for(const [change,reason] of [[()=>f.changeSource(),'source_changed'],[()=>f.changeSchema(),'schema_changed'],[()=>f.semantic.index++,'index_changed'],[()=>f.semantic.extractor+='v2','extractor_changed'],[()=>f.semantic.embedding+='v2','embedding_changed'],[()=>f.semantic.policy+='v2','policy_changed'],[()=>f.semantic.threshold=.4,'threshold_changed']]){
  change();const before=f.stats(),result=await f.prepare(f.service());assert.equal(result.samplingCheckpoint.status,'saved');assert.equal(result.samplingCheckpoint.reason,reason);assert.equal(f.stats().recalls,before.recalls+1);
 }
 assert.equal(f.stats().requests,0);
});

test('damaged snapshot is rebuilt, and incomplete index never becomes a reusable checkpoint',async()=>{
 const f=await fixture();f.setReady(false);assert.equal((await f.prepare(f.service())).canStart,false);
 await assert.rejects(()=>fs.readdir(path.join(f.directory,'sampling-preparations')),/ENOENT/);
 f.setReady(true);await f.prepare(f.service());
 const file=path.join(f.directory,'sampling-preparations',(await fs.readdir(path.join(f.directory,'sampling-preparations')))[0]);
 const value=JSON.parse(await fs.readFile(file,'utf8'));value.payload.selected.samples[0].body='tampered';await fs.writeFile(file,JSON.stringify(value));
 assert.equal((await f.prepare(f.service())).samplingCheckpoint.reason,'corrupt');assert.equal(f.stats().requests,0);
});

test('without a cheap source revision, verify current bodies but still reuse recall and fixed sample work',async()=>{
 const f=await fixture();f.options.sourceRevision=null;
 await f.prepare(f.service());const second=await f.prepare(f.service());assert.equal(second.samplingCheckpoint.status,'reused');assert.deepEqual(f.stats(),{reads:2,recalls:1,requests:0});
});

test('a source change during checkpoint verification does not return the stale checkpoint',async()=>{
 const f=await fixture();await f.prepare(f.service());let checks=0;
 f.options.sourceRevision=async()=>++checks===1?1:2;
 const result=await f.prepare(f.service());assert.notEqual(result.samplingCheckpoint?.status,'reused');assert.equal(f.stats().recalls,2);assert.equal(f.stats().requests,0);
});

test('without a source revision, recheck index identity after reading current bodies',async()=>{
 const f=await fixture();f.options.sourceRevision=null;await f.prepare(f.service());
 const readRows=f.options.readRows;f.options.readRows=async()=>{const rows=await readRows();f.semantic.index++;return rows;};
 const next=await f.prepare(f.service());assert.equal(next.samplingCheckpoint.reason,'index_changed');assert.equal(f.stats().recalls,2);assert.equal(f.stats().requests,0);
});
