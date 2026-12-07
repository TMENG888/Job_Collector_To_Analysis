import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {withTaskDatabaseQueue,retryDatabaseLock} from './task_database_queue.mjs';
import {snapshotTaskOutput,backupTaskDatabase,inspectTaskBackup} from './task_output_backup.mjs';
import {writeNativeChannelRows,nativeTaskCounts} from './collector_native_sink.mjs';
import {withChannelHeartbeat} from './collector_channel_heartbeat.mjs';
import {createCollectorProgressSink} from './collector_progress_sink.mjs';

const platforms=['shixiseng','iguopin','mohrss','job51','zhaopin','jobonline'];
const names=['实习僧','国聘','公共招聘网','前程无忧','智联招聘','就业在线'];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const latch=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const base='E:/Codex/work/2026-11-30-backup-queue';await fs.mkdir(base,{recursive:true});
async function fixture(){
  const dir=await fs.mkdtemp(path.join(base,'test-')),root=path.join(dir,'backups');
  const task={id:'owned',outputDir:path.join(dir,'任务数据','owned')};
  await fs.mkdir(task.outputDir,{recursive:true});await fs.writeFile(path.join(task.outputDir,'任务归属.json'),JSON.stringify({task_id:task.id,backup_root:root}));
  await snapshotTaskOutput(task,{root});return {task,root,dir};
}
function child(args){
  const p=spawn(process.execPath,args,{windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});let output='';
  p.stdout.on('data',b=>output+=b);p.stderr.on('data',b=>output+=b);
  const done=new Promise((resolve,reject)=>{p.once('error',reject);p.once('close',code=>code===0?resolve(output):reject(Error(output||'child exit '+code)));});
  return {p,done};
}
if(process.argv[2]==='writer'){
  const task=JSON.parse(process.argv[3]),index=Number(process.argv[4]);
  await withChannelHeartbeat({outputDir:task.outputDir,taskId:task.id,platform:platforms[index],summary:()=>({rows:20})},async()=>{
    for(let batch=0;batch<4;batch++)await writeNativeChannelRows(task.outputDir,task.id,Array.from({length:5},(_,n)=>({platform:names[index],job_id:`${index}-${batch}-${n}`,job_name:'并发备份测试',job_description:'验证事务和独立备份'})));
  });
  process.exit(0);
}

test('temporary locks back off, exhausted retry is bounded, permanent errors do not retry',async()=>{
  let calls=0;const waits=[];
  assert.equal(await retryDatabaseLock(()=>{if(++calls<3)throw Object.assign(Error('database is locked'),{code:'ERR_SQLITE_ERROR',errcode:5});return 42;},{wait:async ms=>waits.push(ms)}),42);
  assert.deepEqual(waits,[250,500]);calls=0;
  await assert.rejects(retryDatabaseLock(()=>{calls++;throw Object.assign(Error('busy'),{code:'SQLITE_BUSY'});},{wait:async()=>{}}),/busy/);assert.equal(calls,5);
  for(const code of ['SQLITE_FULL','SQLITE_CORRUPT','EACCES','ENOSPC','TASK_OUTPUT_OWNERSHIP']){
    calls=0;await assert.rejects(retryDatabaseLock(()=>{calls++;throw Object.assign(Error(code),{code});},{wait:async()=>assert.fail('permanent error retried')}));assert.equal(calls,1);
  }
});

test('same task queues; another task proceeds; failed action releases queue; nested backup lease works',async()=>{
  const {task}=await fixture(),{task:other}=await fixture();const entered=latch(),release=latch(),order=[];
  const first=withTaskDatabaseQueue(task,async()=>{order.push(1);entered.resolve();await release.promise;await withTaskDatabaseQueue(task,async()=>order.push(2));throw Error('fixture failure');});
  const rejected=assert.rejects(first,/fixture failure/);await entered.promise;
  const next=withTaskDatabaseQueue(task,async()=>order.push(3));
  await withTaskDatabaseQueue(other,async()=>order.push('other'));assert.deepEqual(order,[1,'other']);
  release.resolve();await rejected;await next;assert.deepEqual(order,[1,'other',2,3]);
  assert.equal(await fs.stat(path.join(task.outputDir,'统一采集数据.sqlite.write-backup.lock')).catch(()=>null),null);
});

test('six real collector processes queue writes, heartbeats and backups without lost rows',async()=>{
  const {task,root,dir}=await fixture();
  const workers=platforms.map((_,i)=>child([fileURLToPath(import.meta.url),'writer',JSON.stringify(task),String(i)]));
  try{await Promise.all(workers.map(w=>w.done));}finally{for(const w of workers)if(w.p.exitCode===null)w.p.kill();}
  const source=await nativeTaskCounts(task.outputDir,task.id);assert.equal(source.rows,120);
  const backupFile=path.join(root,task.id,'files','统一采集数据.sqlite'),db=new DatabaseSync(backupFile,{readOnly:true});
  try{
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('SELECT count(*) AS n FROM jobs').get().n,120);
    assert.equal(db.prepare('SELECT count(DISTINCT platform) AS n FROM jobs').get().n,6);
    for(const row of db.prepare('SELECT platform,count(*) AS n FROM jobs GROUP BY platform').all())assert.equal(row.n,20);
  }finally{db.close();}
  assert.ok((await inspectTaskBackup(task,{root})).files.some(f=>f.relative==='统一采集数据.sqlite'));
  console.log('Six-process evidence: '+dir);
});

test('real SQLite exclusive lock is retried and backup succeeds after lock release',async()=>{
  const {task,root}=await fixture();await writeNativeChannelRows(task.outputDir,task.id,[{platform:'智联招聘',job_id:'kept',job_name:'已提交的数据'}]);
  const file=path.join(task.outputDir,'统一采集数据.sqlite');
  const holder=child(['--input-type=module','-e',`import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE');process.send('locked');setTimeout(()=>{db.exec('COMMIT');db.close();process.disconnect();},1800);`,file]);
  const warnings=[],original=console.warn;
  try{
    await new Promise((resolve,reject)=>{holder.p.once('message',resolve);holder.p.once('exit',code=>{if(code)reject(Error('holder failed'));});});
    console.warn=message=>warnings.push(message);
    await backupTaskDatabase(task,{root});await holder.done;
    assert.ok(warnings.some(v=>v.includes('备份第1次重试')),'must exercise real lock retry');
    assert.equal((await nativeTaskCounts(task.outputDir,task.id)).rows,1);
    assert.ok((await inspectTaskBackup(task,{root})).files.some(f=>f.relative==='统一采集数据.sqlite'));
  }finally{console.warn=original;if(holder.p.exitCode===null)holder.p.kill();}
});

test('buffer serializes flushes and retains arrivals while waiting for a backup',async()=>{
  const entered=latch(),release=latch(),written=[];let active=0,peak=0;
  const sink=createCollectorProgressSink({enabled:true,maxRows:1,write:async rows=>{peak=Math.max(peak,++active);if(!written.length){entered.resolve();await release.promise;}written.push(...rows);active--;}});
  const first=sink.append([{platform:'智联招聘',job_id:'a'}]);await entered.promise;
  const second=sink.append([{platform:'智联招聘',job_id:'b'}]);release.resolve();await Promise.all([first,second]);
  assert.equal(peak,1);assert.deepEqual(written.map(r=>r.job_id),['a','b']);assert.equal(sink.pending,0);
});

test('failed buffered write preserves old batch and newer evidence for subsequent retry',async()=>{
  const entered=latch(),release=latch();let fail=true;const written=[];
  const sink=createCollectorProgressSink({enabled:true,maxRows:1,write:async rows=>{if(fail){entered.resolve();await release.promise;throw Error('backup failed');}written.push(...rows);}});
  const first=sink.append([{platform:'智联招聘',job_id:'a',text:'old'},{platform:'智联招聘',job_id:'b'}]);
  const firstFailed=assert.rejects(first,/backup failed/);await entered.promise;
  const secondFailed=assert.rejects(sink.append([{platform:'智联招聘',job_id:'a',text:'new'}]),/backup failed/);
  release.resolve();await Promise.all([firstFailed,secondFailed]);assert.equal(sink.pending,2);
  fail=false;await sink.flush();assert.equal(written.find(r=>r.job_id==='a').text,'new');assert.equal(written.length,2);
});
