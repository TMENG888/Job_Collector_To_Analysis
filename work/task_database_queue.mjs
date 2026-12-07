import fs from 'node:fs/promises';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {withAccountLock} from './collection_concurrency.mjs';

const tails=new Map(),scope=new AsyncLocalStorage();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function isTransientDatabaseLock(error){
  const sqliteCode=Number(error?.errcode);
  return ['SQLITE_BUSY','SQLITE_LOCKED','EBUSY'].includes(error?.code)
    ||Number.isInteger(sqliteCode)&&[5,6].includes(sqliteCode&255)
    ||/\bdatabase (?:table |schema )?is locked\b/i.test(error?.message||'');
}

// Retry only temporary locking. Ownership, corruption, disk-full and permission
// failures are not hidden by a blanket retry. Each action must close/rollback
// its connection before throwing, so the delay never holds a SQLite lock.
export async function retryDatabaseLock(action,{delays=[250,500,1000,2000],wait=sleep,onRetry=()=>{}}={}){
  for(let attempt=0;;attempt++){
    try{return await action();}
    catch(error){
      if(!isTransientDatabaseLock(error)||attempt>=delays.length)throw error;
      onRetry({attempt:attempt+1,delayMs:delays[attempt],error});
      await wait(delays[attempt]);
    }
  }
}

// One FIFO per task database, not per platform and not for the whole app.
// The file lock also coordinates separate collector processes. The async scope
// lets the post-commit backup join its writer's existing lease without deadlock.
export async function withTaskDatabaseQueue(task,action,{timeoutMs=60000}={}){
  const directory=await fs.realpath(task.outputDir);
  const file=path.join(directory,'统一采集数据.sqlite');
  const key=process.platform==='win32'?file.toLowerCase():file;
  const current=scope.getStore();
  if(current?.key===key&&current.active)return action();
  const previous=tails.get(key)||Promise.resolve();
  const pending=previous.catch(()=>{}).then(async()=>{
    const deadline=Date.now()+timeoutMs;
    const result=await withAccountLock(file+'.write-backup.lock',task.id,async()=>{
      const lease={key,active:true};
      try{return {value:await scope.run(lease,action)};}finally{lease.active=false;}
    },{interval:100,shouldStop:()=>Date.now()>=deadline});
    if(result?.code===43)throw Object.assign(Error('同一任务的入库/备份队列等待超时，请核对占用进程后续采'),{code:'OUTPUT_LOCKED',phase:'database_queue',stopChannel:true});
    return result.value;
  });
  tails.set(key,pending);
  try{return await pending;}finally{if(tails.get(key)===pending)tails.delete(key);}
}
