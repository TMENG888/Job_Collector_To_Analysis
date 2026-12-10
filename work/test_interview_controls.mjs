import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {collectNowcoderInterviews,readInterviewSnapshot,interviewPaths} from './nowcoder_interviews.mjs';
import {createInterviewCollectionControl} from './interview_collection_control.mjs';
import {renderInterviewPanel} from '../job_collector_ui/public/interview-tools.js';
const root=process.env.JOB_TEST_WORK_DIR||'E:/Codex/work/2026-12-11-channel-controls/tests';
await fs.mkdir(root,{recursive:true});
const read=file=>fs.readFile(file,'utf8').then(JSON.parse);
async function fixture(){const outputDir=await fs.mkdtemp(path.join(root,'case-'));return {id:path.basename(outputDir),label:'开发',outputDir,status:'running',interviews:{enabled:true,defaultChannelVersion:1,roleKey:'开发',keywords:['开发']}};}
const response=data=>({ok:true,json:async()=>({code:0,data})});
const search=()=>response({total:1,totalPage:1,records:[{data:{contentType:250,contentData:{id:'1',title:'开发面经',content:'搜索摘要'}}}]});
const detail=()=>response({id:'1',title:'开发面经',content:'1. 如何保证数据一致性？这是完整正文。'});

test('pause during a search saves the response; resume fills details without repeating the page',async()=>{
 const task=await fixture(),calls=[];let release,started;
 const gate=new Promise(r=>release=r),begin=new Promise(r=>started=r);
 const request=async url=>{calls.push(url);if(url.endsWith('/search')){started();await gate;return search();}return detail();};
 const control=createInterviewCollectionControl({collect:options=>collectNowcoderInterviews({...options,request})});
 await control.command(task,'resume');await begin;
 await assert.rejects(control.command(task,'resume'),/仍在运行/);
 await control.command(task,'pause');assert.equal((await readInterviewSnapshot(task)).status,'stopping');release();await control.settled(task.id);
 const saved=await read(interviewPaths(task.outputDir).checkpoint);assert.equal(saved.posts.length,1);assert.equal(saved.queries['开发'].nextPage,2);assert.equal(saved.posts[0].content_status,'search_excerpt');
 assert.equal((await readInterviewSnapshot(task)).status,'paused');
 await control.command(task,'resume');await control.settled(task.id);
 assert.equal(calls.length,2);assert.match(calls[1],/detail/);assert.equal((await readInterviewSnapshot(task)).details,1);assert.equal((await readInterviewSnapshot(task)).status,'completed');
});
test('manual continuation retries a transient failure immediately and keeps checkpoint ownership',async()=>{
 const task=await fixture();await collectNowcoderInterviews({taskId:task.id,outputDir:task.outputDir,settings:task.interviews,request:async()=>{throw TypeError('fetch failed');}});
 assert.equal((await readInterviewSnapshot(task)).status,'blocked');let calls=0;
 const control=createInterviewCollectionControl({collect:opts=>collectNowcoderInterviews({...opts,request:async()=>{calls++;return response({total:0,totalPage:0,records:[]});}})});
 await control.command(task,'resume');await control.settled(task.id);assert.equal(calls,1);assert.equal((await readInterviewSnapshot(task)).status,'completed');
 const cp=await read(interviewPaths(task.outputDir).checkpoint);assert.equal(cp.recoveryRetries,1);assert.equal(cp.requests,2);
 await fs.writeFile(interviewPaths(task.outputDir).checkpoint,JSON.stringify({...cp,task_id:'other'}));await assert.rejects(control.command(task,'resume'),/归属/);
});
test('persisted pause prevents a later whole-task run from silently restarting interviews',async()=>{
 const task=await fixture(),control=createInterviewCollectionControl();await control.command(task,'pause');let calls=0;
 const result=await collectNowcoderInterviews({taskId:task.id,outputDir:task.outputDir,settings:task.interviews,request:async()=>{calls++;return search();}});
 assert.equal(calls,0);assert.equal(result.status,'paused');
});
test('pause in one task does not stop another task; completed bodies survive resume',async()=>{
 const a=await fixture(),b=await fixture(),control=createInterviewCollectionControl();await control.command(a,'pause');
 let calls=0;const run=()=>collectNowcoderInterviews({taskId:b.id,outputDir:b.outputDir,settings:b.interviews,request:async url=>{calls++;return url.endsWith('/search')?search():detail();}});
 await run();await run();assert.equal(calls,2);assert.equal((await readInterviewSnapshot(b)).details,1);assert.equal((await readInterviewSnapshot(a)).status,'paused');
});
test('duplicate collector is rejected by the cross-process collection lock',async()=>{
 const task=await fixture();let release,started;const gate=new Promise(r=>release=r),begin=new Promise(r=>started=r);
 const args={taskId:task.id,outputDir:task.outputDir,settings:task.interviews,request:async()=>{started();await gate;return response({total:0,totalPage:0,records:[]});}};
 const first=collectNowcoderInterviews(args);await begin;try{await assert.rejects(collectNowcoderInterviews(args),{code:'already_running'});}finally{release();await first;}
});
test('panel exposes independent controls while other job channels are running',()=>{
 const render=status=>renderInterviewPanel({status:'running',interviews:{enabled:true,status}},{number:String,escapeHtml:String});
 assert.match(render('running'),/data-interview="pause"[^>]*>暂停采集/);
 assert.match(render('blocked'),/data-interview="resume"[^>]*>继续采集/);
 assert.match(render('stopping'),/disabled aria-busy="true"[^>]*>正在暂停/);
});
