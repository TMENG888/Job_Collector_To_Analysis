import fs from 'node:fs/promises';
import path from 'node:path';
import {writeJsonAtomic} from './collector_storage.mjs';
import {taskWriteContext} from './task_output_backup.mjs';

const keyOf=row=>JSON.stringify([row.platform,String(row.job_id)]);
const failure=message=>Object.assign(new Error(message),{code:'OUTPUT_LOCKED',stopChannel:true});

// One owner per channel (the collection scheduler). The pending journal is
// mirrored with checkpoints; a DB commit is acknowledged only after its backup.
// Replaying a commit whose acknowledgement was interrupted is idempotent.
export async function createDurableCollectorSink({file,taskId,channel,write,maxRows=100,intervalMs=5000,maxPending=1000,persist=writeJsonAtomic,now=()=>new Date().toISOString()}={}){
  if(!file||!taskId||!channel||typeof write!=='function')throw new Error('待入库队列缺少任务、渠道或写入器');
  if(!Number.isInteger(maxRows)||maxRows<1||!(intervalMs>0)||maxPending<maxRows)throw new Error('待入库队列批次配置无效');
  await taskWriteContext(file);
  await fs.mkdir(path.dirname(file),{recursive:true});
  const saved=await fs.readFile(file,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(saved&&(saved.task_id!==taskId||saved.channel!==channel||saved.version!==1||!Array.isArray(saved.pending)))throw failure('待入库队列归属或格式不一致');
  const pending=new Map();
  function validate(row){if(!row?.platform||!row?.job_id||row.task_id&&row.task_id!==taskId)throw failure('待入库记录缺少身份或任务归属不一致');}
  for(const row of saved?.pending||[]){validate(row);pending.set(keyOf(row),row);}
  let lastCollectedAt=saved?.lastCollectedAt||null,lastCommittedAt=saved?.lastCommittedAt||null;
  let collectedRows=Number(saved?.collectedRows)||0,committedRows=Number(saved?.committedRows)||0;
  let serial=Promise.resolve(),running=null,timer=null,error=null,closed=false;
  const locked=action=>{const result=serial.then(action);serial=result.catch(()=>{});return result;};
  const snapshot=()=>({version:1,task_id:taskId,channel,pending:[...pending.values()],pendingRows:pending.size,lastCollectedAt,lastCommittedAt,collectedRows,committedRows,lastError:error?{message:error.message,at:now()}:null});
  const save=()=>persist(file,snapshot());
  function check(){if(error)throw error;}
  function schedule(){
    if(closed||error||running||timer||!pending.size)return;
    timer=setTimeout(()=>{timer=null;flush().catch(()=>{});},pending.size>=maxRows?0:intervalMs);
  }
  async function fail(cause){
    error=cause;error.stopChannel=true;
    // A failed diagnostic save must never replace the original storage error.
    await locked(save).catch(()=>{});
    throw error;
  }
  function flush(){
    if(timer){clearTimeout(timer);timer=null;}
    if(running)return running;
    if(error)return Promise.reject(error);
    running=(async()=>{
      for(;;){
        check();
        const batch=await locked(()=>[...pending.entries()].slice(0,maxRows));
        if(!batch.length)break;
        await write(batch.map(([,row])=>row));
        await locked(async()=>{
          for(const [key,row]of batch)if(pending.get(key)===row)pending.delete(key);
          const previousAt=lastCommittedAt,previousCount=committedRows;
          lastCommittedAt=now();committedRows+=batch.length;
          try{await save();}
          catch(cause){
            for(const [key,row]of batch)if(!pending.has(key))pending.set(key,row);
            lastCommittedAt=previousAt;committedRows=previousCount;throw cause;
          }
        });
        // Release the shared DB queue between bounded batches.
        await new Promise(resolve=>setImmediate(resolve));
      }
    })().catch(fail).finally(()=>{running=null;schedule();});
    return running;
  }
  const sink={check,flush,
    async append(rows,{replay=false}={}){
      check();if(closed)throw failure('待入库队列已关闭');
      rows.forEach(validate);
      try{await locked(async()=>{
        check();for(const raw of rows){const row=structuredClone(raw);pending.set(keyOf(row),row);}
        if(rows.length&&!replay){lastCollectedAt=now();collectedRows+=rows.length;}
        await save();
      });}catch(cause){return fail(cause);}
      // Only backpressure waits for DB work. Ordinary pages await durable disk
      // staging, then continue fetching while a single writer drains the queue.
      if(pending.size>=maxPending)await flush();
      else if(pending.size>=maxRows)flush().catch(()=>{});
      else schedule();
      check();
    },
    async close(){closed=true;if(timer){clearTimeout(timer);timer=null;}await flush();},
    get pending(){return pending.size;}
  };
  // Interrupted batches are recovered before any new website requests.
  if(pending.size)await flush();
  return sink;
}

export async function readDurableCollectorStatus(outputDir,taskId,channel='job51'){
  const file=path.join(outputDir,'断点数据','入库队列',channel+'.json');
  try{
    const saved=JSON.parse(await fs.readFile(file,'utf8'));
    if(saved.task_id!==taskId||saved.channel!==channel||saved.version!==1)return null;
    return {pendingRows:saved.pending.length,lastCollectedAt:saved.lastCollectedAt,lastCommittedAt:saved.lastCommittedAt,lastError:saved.lastError};
  }catch(error){if(error.code==='ENOENT')return null;return {pendingRows:null,lastError:{message:'待入库状态读取失败'}};}
}
