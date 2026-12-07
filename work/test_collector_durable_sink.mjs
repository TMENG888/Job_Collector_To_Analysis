import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {EventEmitter} from 'node:events';
import {spawn} from 'node:child_process';
import {collect51Records} from './job51/collector.mjs';
import {normalize51Records} from './job51/normalizer.mjs';
import {createDurableCollectorSink,readDurableCollectorStatus} from './collector_durable_sink.mjs';
import {writeNativeChannelRows,nativeTaskCounts,readNativeTaskRows} from './collector_native_sink.mjs';
import {snapshotTaskOutput} from './task_output_backup.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';
import {renderCollectionDashboard} from '../job_collector_ui/public/collection-dashboard.js';

const base='E:/Codex/work/20261207-page-batching-tests';await fs.mkdir(base,{recursive:true});
const row=(id,extra={})=>({task_id:'owned',platform:'前程无忧',job_id:String(id),job_name:'岗位 '+id,job_description:'开发系统 '+id,...extra});
const latch=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve:()=>resolve()};};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function fixture(){
  const dir=await fs.mkdtemp(path.join(base,'case-')),task={id:'owned',outputDir:path.join(dir,'任务数据','owned')},root=path.join(dir,'backups');
  await fs.mkdir(task.outputDir,{recursive:true});await fs.writeFile(path.join(task.outputDir,'任务归属.json'),JSON.stringify({task_id:task.id,backup_root:root}));
  await snapshotTaskOutput(task,{root});
  const file=path.join(task.outputDir,'断点数据','入库队列','job51.json');
  return {file,task,root,options:{file,taskId:task.id,channel:'job51'}};
}
test('a small page is durable before return and timer commits without another append',async()=>{
  const f=await fixture(),done=latch(),batches=[];
  const sink=await createDurableCollectorSink({...f.options,intervalMs:40,write:async rows=>{batches.push(rows);done.resolve();}});
  try{
    await sink.append([row(1),row(2)]);
    assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).pending.length,2);
    const mirrored=JSON.parse(await fs.readFile(path.join(f.root,'owned','files','断点数据','入库队列','job51.json'),'utf8'));
    assert.equal(mirrored.pending.length,2);assert.equal(batches.length,0);
    await Promise.race([done.promise,sleep(2000).then(()=>assert.fail('timer did not flush'))]);
    await sink.flush();assert.equal(sink.pending,0);assert.equal(batches.length,1);
  }finally{await sink.close();}
});
test('100 rows starts background work; newer same-ID append survives in-flight acknowledgement',async()=>{
  const f=await fixture(),entered=latch(),release=latch(),batches=[];
  const sink=await createDurableCollectorSink({...f.options,write:async rows=>{batches.push(rows);if(batches.length===1){entered.resolve();await release.promise;}}});
  try{
    await sink.append(Array.from({length:100},(_,i)=>row(i)));await entered.promise;
    await sink.append([row(1,{job_name:'更新版本'})]);
    assert.equal(JSON.parse(await fs.readFile(f.file,'utf8')).pending.find(r=>r.job_id==='1').job_name,'更新版本');
    release.resolve();await sink.close();
    assert.deepEqual(batches.map(b=>b.length),[100,1]);assert.equal(batches[1][0].job_name,'更新版本');
  }finally{release.resolve();await sink.close();}
});
test('failed writes stop collection and restart recovers the durable journal',async()=>{
  const f=await fixture();const sink=await createDurableCollectorSink({...f.options,write:async()=>{throw Error('disk fixture failure');}});
  await sink.append([row(1)]);await assert.rejects(sink.close(),/disk fixture failure/);
  assert.throws(()=>sink.check(),/disk fixture failure/);assert.equal((await readDurableCollectorStatus(f.task.outputDir,'owned')).pendingRows,1);
  const rows=[];const recovered=await createDurableCollectorSink({...f.options,write:async batch=>rows.push(...batch)});
  await recovered.close();assert.equal(rows.length,1);assert.equal(recovered.pending,0);
});
test('commit before journal acknowledgement failure replays idempotently with real SQLite and backup',async()=>{
  const f=await fixture();let rejectAck=true;
  const options={...f.options,write:batch=>writeNativeChannelRows(f.task.outputDir,f.task.id,batch)};
  const sink=await createDurableCollectorSink({...options,persist:async(file,value)=>{if(!value.pending.length&&rejectAck){rejectAck=false;throw Error('ack fixture failure');}await writeJsonAtomic(file,value);}});
  await sink.append([row(1)]);await assert.rejects(sink.close(),/ack fixture failure/);
  const first=await nativeTaskCounts(f.task.outputDir,'owned');assert.equal(first.rows,1);assert.equal(sink.pending,1);
  const recovered=await createDurableCollectorSink(options);await recovered.close();
  const second=await nativeTaskCounts(f.task.outputDir,'owned');assert.equal(second.rows,1);assert.deepEqual(first.channelHeartbeats,second.channelHeartbeats);
  const backup=new DatabaseSync(path.join(f.root,'owned','files','统一采集数据.sqlite'),{readOnly:true});
  try{assert.equal(backup.prepare('SELECT count(*) n FROM jobs').get().n,1);}finally{backup.close();}
});
test('backpressure waits at the configured bound, close drains an underfilled tail',async()=>{
  const f=await fixture(),entered=latch(),release=latch();let calls=0,returned=false;
  const sink=await createDurableCollectorSink({...f.options,maxRows:2,maxPending:4,write:async()=>{if(++calls===1){entered.resolve();await release.promise;}}});
  const appending=sink.append([row(1),row(2),row(3),row(4)]).then(()=>{returned=true;});
  await entered.promise;assert.equal(returned,false);release.resolve();await appending;
  await sink.append([row(5)]);await sink.close();assert.equal(calls,3);assert.equal(sink.pending,0);
});
test('ownership is checked before any partial write and damaged journals fail closed',async()=>{
  const f=await fixture();let calls=0;
  const sink=await createDurableCollectorSink({...f.options,write:async()=>calls++});
  await assert.rejects(sink.append([row(1),row(2,{task_id:'foreign'})]),/归属/);assert.equal(sink.pending,0);await sink.close();assert.equal(calls,0);
  await fs.writeFile(f.file,JSON.stringify({version:1,task_id:'foreign',channel:'job51',pending:[]}));
  await assert.rejects(createDurableCollectorSink({...f.options,write:async()=>calls++}),/归属/);
});
test('shared native writer yields every 100 rows so another platform commits before a large import ends',async()=>{
  const f=await fixture(),order=[],metrics=[];let competitor;
  await writeNativeChannelRows(f.task.outputDir,'owned',Array.from({length:350},(_,i)=>row(i)),{onBatch:stat=>{
    order.push('job51');metrics.push(stat);
    if(!competitor)competitor=writeNativeChannelRows(f.task.outputDir,'owned',[row('z',{platform:'智联招聘'})],{onBatch:()=>order.push('zhaopin')});
  }});
  await competitor;
  assert.equal(order.filter(v=>v==='job51').length,4);assert.ok(order.indexOf('zhaopin')<order.lastIndexOf('job51'));
  assert.deepEqual(metrics.map(v=>v.rows),[100,100,100,50]);assert.equal((await nativeTaskCounts(f.task.outputDir,'owned')).rows,351);
  console.log('bounded writer metrics '+JSON.stringify({order,metrics}));
});
test('deleted postings and empty-JD tombstones reject replay without false ingestion heartbeats',async()=>{
  const f=await fixture();await writeNativeChannelRows(f.task.outputDir,'owned',[row(1)]);
  const before=await nativeTaskCounts(f.task.outputDir,'owned'),db=new DatabaseSync(path.join(f.task.outputDir,'统一采集数据.sqlite'));
  try{db.exec(`CREATE TABLE deleted_postings(platform TEXT,job_id TEXT,PRIMARY KEY(platform,job_id));
    INSERT INTO deleted_postings VALUES('前程无忧','2');
    CREATE TRIGGER deleted_postings_insert BEFORE INSERT ON jobs WHEN EXISTS(SELECT 1 FROM deleted_postings WHERE platform=NEW.platform AND job_id=NEW.job_id) BEGIN SELECT RAISE(IGNORE); END;`);
    const columns=db.prepare('PRAGMA table_info(empty_jd_deleted)').all();
    assert.ok(columns.some(c=>c.name==='platform'));
    db.prepare('INSERT INTO empty_jd_deleted(platform,job_id,raw,deleted_at) VALUES(?,?,?,?)').run('前程无忧','3','{}',new Date().toISOString());
  }finally{db.close();}
  await writeNativeChannelRows(f.task.outputDir,'owned',[row(2),row(3,{job_description:''})]);
  const after=await nativeTaskCounts(f.task.outputDir,'owned');assert.equal(after.rows,1);assert.deepEqual(before.channelHeartbeats,after.channelHeartbeats);
  assert.equal((await readNativeTaskRows(f.task.outputDir,'owned')).length,1);
});
test('dashboard keeps pending records separate from ingested count and escapes errors',()=>{
  const html=renderCollectionDashboard({id:'x',platforms:['job51'],metrics:{knowledgeRows:10,liveCollection:{platformCounts:{job51:10}},channelIngestion:{job51:{pendingRows:7,lastCollectedAt:'2026-12-07T01:00:00Z',lastError:{message:'<script>bad</script>'}}}}},{number:String,escapeHtml:s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')});
  assert.match(html,/待入库 7 条/);assert.match(html,/>10<small>条/);assert.doesNotMatch(html,/<script>/);assert.match(html,/最近采集/);
});
test('real collector page callback commits the first 100 rows before all 120 rows finish',async()=>{
  const f=await fixture(),committed=latch(),release=latch(),reachedLastPage=latch();let finished=false;
  const sink=await createDurableCollectorSink({...f.options,write:async rows=>{
    await writeNativeChannelRows(f.task.outputDir,'owned',rows);
    if((await nativeTaskCounts(f.task.outputDir,'owned')).rows>=100)committed.resolve();
  }});
  const page=new EventEmitter();let url='about:blank';page.url=()=>url;page.goto=async value=>{url=value};page.close=async()=>{};page.screenshot=async()=>{};
  page.locator=()=>({filter(){return this;},allInnerTexts:async()=>[],innerText:async()=>''});
  page.evaluate=async(_fn,args)=>{
    if(args.operation==='session_client_ready')return true;
    if(args.pageNo===6){reachedLastPage.resolve();await release.promise;}
    const items=Array.from({length:20},(_,i)=>({jobId:String((args.pageNo-1)*20+i),jobName:'岗位',jobDescribe:'开发系统'}));
    queueMicrotask(()=>page.emit('response',{url:()=>`https://we.51job.com/api/job/search-pc?pageNum=${args.pageNo}`,status:()=>200,text:async()=>JSON.stringify({status:'1',resultbody:{job:{items,totalCount:120}}})}));return {ok:true};
  };
  const city={name:'北京',code:'010000'},checkpointPath=path.join(f.task.outputDir,'断点数据','job51_test.json');
  const collecting=collect51Records('fixture',city,{checkpointPath,contextFactory:async()=>({newPage:async()=>page,close:async()=>{}}),wait:async()=>{},checkProgress:sink.check,onProgress:p=>sink.append(normalize51Records(p.records,'fixture',city,p.total,{htmlToText:String,collectedAt:'2026-12-07T00:00:00Z'}),{replay:p.replay})}).then(result=>{finished=true;return result;});
  try{
    await Promise.all([reachedLastPage.promise,committed.promise]);
    assert.equal(finished,false);assert.equal((await nativeTaskCounts(f.task.outputDir,'owned')).rows,100);
    release.resolve();assert.equal((await collecting).records.length,120);await sink.close();
    assert.equal((await nativeTaskCounts(f.task.outputDir,'owned')).rows,120);assert.equal(sink.pending,0);
  }finally{release.resolve();await collecting;await sink.close();}
});
test('abrupt collector process exit leaves durable pages recoverable in a new owner',async()=>{
  const f=await fixture();
  const source=`import {createDurableCollectorSink} from ${JSON.stringify(new URL('./collector_durable_sink.mjs',import.meta.url).href)};
    const options=JSON.parse(process.argv[1]);
    const sink=await createDurableCollectorSink({...options,write:async()=>{throw Error('not due yet');}});
    await sink.append([{platform:'前程无忧',job_id:'crash',job_name:'persisted'}]);process.exit(0);`;
  const child=spawn(process.execPath,['--input-type=module','-e',source,JSON.stringify(f.options)],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',b=>stderr+=b);
  await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(stderr)));});
  const recovered=await createDurableCollectorSink({...f.options,write:rows=>writeNativeChannelRows(f.task.outputDir,'owned',rows)});await recovered.close();
  assert.equal((await nativeTaskCounts(f.task.outputDir,'owned')).rows,1);assert.equal(recovered.pending,0);
});
