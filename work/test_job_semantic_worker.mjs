import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {openSemanticStore} from './job_semantic_index.mjs';
import {acquireSemanticWorkerLock} from './job_semantic_background.mjs';
const root='E:/Codex/temp/20261204-textcnn-incremental/tests';
test('worker lock serializes stale recovery across concurrent processes',async()=>{
 await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(path.join(root,'locks-'));
 const store=openSemanticStore(dir);const first=acquireSemanticWorkerLock(store,dir);
 assert.notEqual(first,null);assert.equal(acquireSemanticWorkerLock(store,dir),null);
 fsSync.closeSync(first);await fs.unlink(path.join(dir,'worker.lock'));store.close();
 const dead=spawn(process.execPath,['-e',''],{windowsHide:true});await new Promise((resolve,reject)=>{dead.once('error',reject);dead.once('exit',resolve);});
 await fs.writeFile(path.join(dir,'worker.lock'),JSON.stringify({pid:dead.pid}));
 const code=`import {openSemanticStore} from ${JSON.stringify(new URL('./job_semantic_index.mjs',import.meta.url).href)};
 import {acquireSemanticWorkerLock} from ${JSON.stringify(new URL('./job_semantic_background.mjs',import.meta.url).href)};
 const store=openSemanticStore(${JSON.stringify(dir)}),fd=acquireSemanticWorkerLock(store,${JSON.stringify(dir)});
 console.log(fd===null?'busy':'acquired');if(fd!==null)await new Promise(r=>setTimeout(r,2000));store.close();`;
 const outputs=await Promise.all(Array.from({length:4},()=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--input-type=module','-e',code],{windowsHide:true});let out='',err='';child.stdout.on('data',x=>out+=x);child.stderr.on('data',x=>err+=x);child.once('error',reject);child.once('exit',c=>c===0?resolve(out.trim()):reject(Error(err)));
 })));
 assert.equal(outputs.filter(x=>x==='acquired').length,1);assert.equal(outputs.filter(x=>x==='busy').length,3);
});
