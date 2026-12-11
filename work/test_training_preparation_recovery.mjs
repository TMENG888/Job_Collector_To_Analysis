import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createInsightTrainingQueue} from './insight-training-queue.mjs';
import {trainingPhase,trainingResumeLabel} from '../job_collector_ui/public/workspace-training-card.js';
import {renderTrainingProgress,renderTrainingJobs} from '../job_collector_ui/public/insight-training-queue.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function fixture(blocked='index_processing'){
 const root='E:/Codex/temp/2026-12-11-training-status-recovery';await fs.mkdir(root,{recursive:true});
 const directory=await fs.mkdtemp(root+'/queue-');let approved=false,available=false;
 const calls={draft:0,prepare:0,start:0,resume:0};
 const doc={id:'schema',notes:'用户输入的岗位检索关键词：通用工程',schema:{retrieval:{skill_keywords:['工具使用']}}};
 const service={credentials:{status:async()=>({configured:true})},status:async()=>({busy:false,credentials:{configured:true}}),
  schemas:{status:async()=>({model:{configured:true},approved:approved?doc:null}),draft:async()=>{calls.draft++;return {id:doc.id,usage:{input:100,output:20,estimate:.01}};},approve:async()=>{approved=true;return doc;}},
  prepareSampling:async()=>{calls.prepare++;await sleep(25);return {canStart:available,annotationReadiness:{status:available?'ready':blocked,message:'核验索引'},semanticRecall:{ready:available,usage:{input:0,output:0,estimate:0}}};},
  start:async()=>{calls.start++;return {id:'run'};},resume:async()=>{calls.resume++;throw Error('no label run exists');},run:async()=>({status:'completed',eligible:true})};
 let queue=createInsightTrainingQueue({directory,service,pollMs:1});
 const settle=async()=>{for(let n=0;n<100;n++){const s=await queue.list();if(!s.busy)return s.jobs[0];await sleep(10);}throw Error('timeout');};
 const job=await queue.enqueue({taskId:'all',inputFile:'kb://all',role:'通用工程',keywords:'通用工程',rows:1000});
 await queue.start(job.id,{confirmed:true});await settle();
 return {calls,job,settle,queue:()=>queue,allow:()=>available=true,reload:()=>queue=createInsightTrainingQueue({directory,service,pollMs:1})};
}
for(const blocked of ['index_processing','needs_samples'])test(`${blocked}: confirmed resume rechecks same job and reuses schema and costs`,async()=>{
 const f=await fixture(blocked);const before=await f.settle();
 assert.equal(before.status,blocked==='index_processing'?'needs_validation':'needs_samples');
 for(let i=0;i<3;i++)await f.queue().list();f.reload();await f.queue().list();
 assert.equal(f.calls.prepare,1);assert.equal(f.calls.start,0);
 await assert.rejects(()=>f.queue().resume(f.job.id,{}),/确认/);
 f.allow();await f.queue().resume(f.job.id,{confirmed:true});const after=await f.settle();
 assert.equal(after.id,before.id);assert.equal(after.status,'completed');assert.equal(after.schemaId,before.schemaId);
 assert.deepEqual(after.schemaUsage,before.schemaUsage);assert.equal(f.calls.draft,1);assert.equal(f.calls.prepare,2);assert.equal(f.calls.start,1);assert.equal(f.calls.resume,0);
 assert.equal((await f.queue().list()).jobs.length,1);
});
test('still-unready resume stays paused, and concurrent confirmations cannot double-start',async()=>{
 const f=await fixture();await f.queue().resume(f.job.id,{confirmed:true});const paused=await f.settle();
 assert.equal(paused.status,'needs_validation');assert.equal(f.calls.start,0);assert.equal(f.calls.draft,1);
 f.allow();const results=await Promise.allSettled([f.queue().resume(f.job.id,{confirmed:true}),f.queue().resume(f.job.id,{confirmed:true})]);await f.settle();
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.calls.start,1);
});
test('paused preparation displays completed schema, waiting samples and an explicit recovery action',()=>{
 const job={id:'job',role:'通用工程',status:'needs_validation',schemaId:'schema',semanticRecall:{status:'index_processing'},sampleCount:500};
 assert.equal(trainingPhase({status:job.status,run:job}),'retrieving');
 assert.equal(trainingResumeLabel(job.status),'检查并继续');
 const detail=renderTrainingProgress(job),list=renderTrainingJobs([job]);
 assert.match(detail,/等待数据准备/);assert.match(detail,/data-state="done"[^>]*>扩展检索词/);
 assert.match(detail,/data-training-resume="job"[^>]*>检查并继续/);assert.doesNotMatch(detail,/data-training-cancel/);
 assert.match(list,/data-training-resume="job"/);assert.doesNotMatch(list,/data-training-cancel/);
 assert.equal(trainingPhase({status:'labeling',run:{schemaId:'schema'}}),'labeling');
});
