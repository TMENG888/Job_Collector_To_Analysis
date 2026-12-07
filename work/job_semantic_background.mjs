import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {semanticIndexConfig,semanticRuntime,openSemanticStore,scanSemanticJobs,processSemanticBatch,bindEmbeddingIdentity} from './job_semantic_index.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function acquireSemanticWorkerLock(store,directory){
 const file=path.join(directory,'worker.lock');let fd=null,acquired=false;
 // Serialize stale-owner recovery as well as creation. Two watchdogs must not
 // remove each other's newly acquired file after observing the same dead PID.
 store.db.exec('BEGIN IMMEDIATE');
 try{
  try{
   const owner=JSON.parse(fsSync.readFileSync(file,'utf8'));
   try{process.kill(owner.pid,0);return null;}catch(e){if(e.code!=='ESRCH')throw e;}
   fsSync.unlinkSync(file);
  }catch(e){if(e instanceof SyntaxError)return null;if(e.code!=='ENOENT')throw e;}
  fd=fsSync.openSync(file,'wx');
  fsSync.writeFileSync(fd,JSON.stringify({pid:process.pid,createdAt:new Date().toISOString()}));
  acquired=true;return fd;
 }finally{store.db.exec('COMMIT');if(fd!==null&&!acquired){fsSync.closeSync(fd);fsSync.unlinkSync(file);}}
}
export async function semanticIndexStatus(dataDir){
 const c=await semanticIndexConfig(dataDir);if(!c)return {enabled:false};let status;try{status=JSON.parse(await fs.readFile(path.join(c.directory,'status.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 return {enabled:true,batchSize:c.batchSize,tailAfterMs:c.tailAfterMs,...status,heartbeat_stale:!status||Date.now()-Date.parse(status.heartbeat_at)>120000};
}
export async function ensureSemanticBackground(dataDir){
 const c=await semanticIndexConfig(dataDir);if(!c)return {started:false};await fs.mkdir(c.directory,{recursive:true});
 try{const status=JSON.parse(await fs.readFile(path.join(c.directory,'status.json'),'utf8'));if(status.status==='blocked'){try{await fs.access(path.join(c.directory,'resume.request'));}catch{return {started:false,blocked:true,error:status.error};}}}catch(e){if(e.code!=='ENOENT')throw e;}
 try{const owner=JSON.parse(await fs.readFile(path.join(c.directory,'worker.lock'),'utf8'));process.kill(owner.pid,0);return {started:false,pid:owner.pid};}catch(e){if(!['ENOENT','ESRCH'].includes(e.code))throw e;}
 const log=await fs.open(path.join(c.directory,'worker.log'),'a');try{const child=spawn(process.execPath,[import.meta.filename,'--data-dir',dataDir],{detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});child.unref();return {started:true,pid:child.pid};}finally{await log.close();}
}
export function startSemanticIndexWatchdog(dataDir){const tick=()=>ensureSemanticBackground(dataDir).catch(e=>console.error('[岗位增量向量]',e.message));void tick();const timer=setInterval(tick,60000);timer.unref();return ()=>clearInterval(timer);}
export async function runSemanticBackground(dataDir,{once=false,force=false}={}){
 const runtime=await semanticRuntime(dataDir);if(!runtime)return;const {config:c,extraction,identity,sourceDatabase}=runtime;
 await fs.mkdir(c.directory,{recursive:true});const lockFile=path.join(c.directory,'worker.lock'),store=openSemanticStore(c.directory);
 let lock;try{lock=acquireSemanticWorkerLock(store,c.directory);}catch(e){store.close();throw e;}
 if(lock===null){store.close();return;}
 await fs.unlink(path.join(c.directory,'resume.request')).catch(e=>{if(e.code!=='ENOENT')throw e;});
 let stopping=false,nextRequest=0;
 const stop=()=>{stopping=true;};process.once('SIGTERM',stop);process.once('SIGINT',stop);
 const {createMatchingEmbeddings}=await import('./matching_embeddings.mjs');
 const embeddings=createMatchingEmbeddings({dataDir,directory:path.join(c.directory,'api'),cache:store.cache,fetcher:async(...args)=>{const at=Math.max(Date.now(),nextRequest);nextRequest=at+350;await sleep(Math.max(0,at-Date.now()));return fetch(...args);}});
 bindEmbeddingIdentity(store,embeddings.identity);
 let lastScan=0,lastError=null,lastBatch=null;
 const publish=(status,extra={})=>writeJsonAtomic(path.join(c.directory,'status.json'),{...store.status(),status,pid:process.pid,batchSize:c.batchSize,tailAfterMs:c.tailAfterMs,modelIdentity:identity,embeddingIdentity:embeddings.identity,error:lastError,lastBatch,heartbeat_at:new Date().toISOString(),...extra});
 try{
  while(!stopping){
   const fresh=await semanticIndexConfig(dataDir);if(!fresh||JSON.stringify(fresh)!==JSON.stringify(c))break;
   try{await fs.access(path.join(c.directory,'stop.request'));break;}catch(e){if(e.code!=='ENOENT')throw e;}
   if(Date.now()-lastScan>=60000){await publish('scanning');await scanSemanticJobs({store,sourceDatabase,modelIdentity:identity});lastScan=Date.now();}
   await publish('processing');
   try{const batch=await processSemanticBatch({store,sourceDatabase,extractorConfig:extraction,modelIdentity:identity,embeddings,batchSize:c.batchSize,tailAfterMs:c.tailAfterMs,force,onProgress:p=>publish('embedding',{batch:p})});lastError=null;lastBatch={...batch,completedAt:new Date().toISOString()};await publish(batch.processed?'batch_complete':'waiting');if(once)break;if(!batch.processed)await sleep(5000);}
   catch(e){lastError=e.message;await publish('blocked');if(once)throw e;break;}
  }
 }finally{await publish(lastError?'blocked':'stopped');store.close();fsSync.closeSync(lock);await fs.unlink(lockFile);process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const {values}=parseArgs({options:{'data-dir':{type:'string'},once:{type:'boolean'},force:{type:'boolean'}}});await runSemanticBackground(values['data-dir'],{once:values.once,force:values.force});}
