import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createInsightTrainingQueue} from './insight-training-queue.mjs';

test('schema failure resumes same queue job and includes failed generation usage',async()=>{
 const root='E:/Codex/temp/20261124-training-recovery';await fs.mkdir(root,{recursive:true});
 const directory=await fs.mkdtemp(root+'/queue-');let drafts=0,starts=0;
 const usage={input:100,output:20,estimate:.001,unknown:0};
 const service={credentials:{status:async()=>({configured:true})},status:async()=>({busy:false,credentials:{configured:true}}),
 schemas:{status:async()=>({model:{configured:true}}),draft:async()=>{drafts++;if(drafts===1)throw Object.assign(Error('DeepSeek返回非JSON；用量已记录，未重试'),{usage});return {id:'draft',usage};},approve:async()=>({id:'approved'})},
 previewSampling:async()=>({canStart:true}),start:async()=>{starts++;return {id:'run'};},run:async()=>({status:'completed',eligible:true})};
 let queue=createInsightTrainingQueue({directory,service,pollMs:1});
 const job=await queue.enqueue({taskId:'all',inputFile:'kb://all',role:'爬虫',keywords:'爬虫',rows:600});
 const settle=async()=>{for(let n=0;n<100;n++){const state=await queue.list();if(!state.busy)return state.jobs[0];await new Promise(r=>setTimeout(r,10));}throw Error('queue timeout');};
 await queue.start(job.id,{confirmed:true});let state=await settle();
 assert.equal(state.status,'failed');assert.equal(state.failurePhase,'drafting');assert.equal(starts,0);
 queue=createInsightTrainingQueue({directory,service,pollMs:1});
 await assert.rejects(()=>queue.resume(job.id,{}),/确认/);
 await queue.resume(job.id,{confirmed:true});state=await settle();
 assert.equal(state.id,job.id);assert.equal(state.status,'completed');assert.equal(starts,1);assert.equal(drafts,2);
 assert.deepEqual(state.schemaUsage,{input:200,output:40,estimate:.002,unknown:0});
 assert.equal((await queue.list()).jobs.length,1);
 await assert.rejects(()=>queue.resume(job.id,{confirmed:true}),/不可继续/);
});
