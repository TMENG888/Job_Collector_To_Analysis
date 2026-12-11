import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {workerOwnerAlive,workerLockRecord} from './background_process_owner.mjs';
import {acquireSemanticWorkerLock} from './job_semantic_background.mjs';
import {openSemanticStore} from './job_semantic_index.mjs';

test('recycled PID is not the legacy lock owner; old heartbeat alone never evicts',()=>{
 const owner={pid:42,created_at:'2026-12-10T10:13:25Z'};
 const created=Date.parse(owner.created_at);
 assert.equal(workerOwnerAlive(owner,()=>({state:'alive',startedAtMs:created+60000})),false);
 assert.equal(workerOwnerAlive(owner,()=>({state:'alive',startedAtMs:created-60000})),true);
 assert.equal(workerOwnerAlive({...owner,createdAt:owner.created_at,created_at:undefined},()=>({state:'alive',startedAtMs:created+60000})),false);
});
test('incarnation token rejects both newer and older unrelated processes',()=>{
 const owner={pid:42,process_start_ms:100000};
 assert.equal(workerOwnerAlive(owner,()=>({state:'alive',startedAtMs:100000})),true);
 for(const startedAtMs of [90000,110000])assert.equal(workerOwnerAlive(owner,()=>({state:'alive',startedAtMs})),false);
});
test('uncertain identity and permission errors retain lock; confirmed dead releases',()=>{
 const owner={pid:42};
 assert.equal(workerOwnerAlive(owner,()=>({state:'unknown'})),true);
 assert.equal(workerOwnerAlive(owner,()=>({state:'alive'})),true);
 assert.equal(workerOwnerAlive({...owner,created_at:'invalid'},()=>({state:'alive',startedAtMs:1000})),true);
 assert.equal(workerOwnerAlive(owner,()=>({state:'dead'})),false);
});
test('Windows integration: reclaim recycled lock without terminating its current PID', {skip:process.platform!=='win32'},async()=>{
 const root='E:/Codex/temp/2026-12-11-vector-worker-recovery';await fs.mkdir(root,{recursive:true});
 const dir=await fs.mkdtemp(path.join(root,'lock-')),file=path.join(dir,'worker.lock');
 const store=openSemanticStore(dir);
 try{
  const record=workerLockRecord();assert.equal(workerOwnerAlive(record),true);
  const legacy={pid:process.pid,created_at:'2000-01-01T00:00:00Z'};
  assert.equal(workerOwnerAlive(legacy),false);await fs.writeFile(file,JSON.stringify(legacy));
  const fd=acquireSemanticWorkerLock(store,dir);assert.notEqual(fd,null);
  assert.equal(acquireSemanticWorkerLock(store,dir),null);
  process.kill(process.pid,0);fsSync.closeSync(fd);await fs.unlink(file);
 }finally{store.close();}
});
