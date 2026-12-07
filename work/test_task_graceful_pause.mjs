import test from 'node:test';
import assert from 'node:assert/strict';
import {createChannelScheduler} from './collection_channel_scheduler.mjs';
import {channelRequest} from './collection_channel_pause.mjs';
const latch=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve:()=>resolve()};};
test('global stop drains parallel in-flight results, saves them and prevents queued/next work',async()=>{
 const started=latch(),release=latch(),saved=[];let requests=0;
 const scheduler=createChannelScheduler({platforms:['a','b','queued'],limit:2,run:async platform=>{
  try{await channelRequest(async()=>{requests++;if(requests===2)started.resolve();await release.promise;});saved.push(platform);await channelRequest(()=>assert.fail('new request after pause'));}
  finally{saved.push(platform+'-flushed');}
 }});
 let done=false;const result=scheduler.start().then(r=>{done=true;return r;});await started.promise;
 scheduler.stopAll();assert.equal(done,false);release.resolve();const outcomes=await result;
 assert.equal(requests,2);assert.deepEqual(saved.sort(),['a','a-flushed','b','b-flushed']);
 assert.equal(outcomes.length,2);assert.ok(outcomes.every(o=>o.error.code==='TASK_PAUSED'));
});
