import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createInterviewKnowledgeStore} from './job_assistant_interviews.mjs';
import {openInterviewIndex} from './interview-hybrid-index.mjs';
import {interviewIndexDirectory,interviewEmbeddings,interviewEmbeddingText} from './interview-retrieval.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';

export async function interviewIndexStatus(dataDir){
  try{return JSON.parse(await fs.readFile(path.join(interviewIndexDirectory(dataDir),'status.json'),'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;return {status:'pending',message:'面经混合索引尚未建立'};}
}
export async function runInterviewIndex(dataDir,{once=false,retry=false,embedder=null,onProgress=()=>{},signal}={}){
  const directory=interviewIndexDirectory(dataDir),index=openInterviewIndex(directory),owner=randomUUID();let acquired=false;
  const statusFile=path.join(directory,'status.json');
  const lease=()=>{
    index.db.exec('BEGIN IMMEDIATE');try{const old=index.db.prepare("SELECT * FROM leases WHERE name='worker'").get();if(old&&old.owner!==owner&&old.expires>Date.now())return false;
      index.db.prepare("INSERT OR REPLACE INTO leases VALUES('worker',?,?)").run(owner,Date.now()+300000);acquired=true;return true;
    }finally{index.db.exec('COMMIT');}
  };
  const embeddings=embedder||interviewEmbeddings(dataDir,index),store=createInterviewKnowledgeStore(dataDir);let lastSignature=null;
  const report=async extra=>{const result={...index.status(embeddings.identity),pid:process.pid,heartbeat_at:new Date().toISOString(),...extra};await writeJsonAtomic(statusFile,result);onProgress(result);return result;};
  try{
    if(!lease())return {status:'already_running'};
    if(!retry&&(await interviewIndexStatus(dataDir)).status==='blocked')return {status:'blocked',message:'上次生成失败，需显式重试；成功向量保留。'};
    do{
      signal?.throwIfAborted();const corpus=await store.indexCorpus();
      if(corpus.signature!==lastSignature){index.sync(corpus.posts,{complete:corpus.complete});lastSignature=corpus.signature;}
      let batch;
      while((batch=index.pending(embeddings.identity,30)).length){
        signal?.throwIfAborted();if(!lease())throw Error('面经索引写入锁已被其他进程接管');await report({status:'embedding',warnings:corpus.warnings});
        const response=await embeddings.embed(batch.map(c=>interviewEmbeddingText(c.input)),{signal,onProgress:async()=>{if(!lease())throw Error('面经索引锁失效');}});
        index.saveVectors(batch,response.vectors,embeddings.identity);
        await report({status:'embedding',warnings:corpus.warnings});
      }
      const result=await report({status:corpus.complete?'ready':'partial',warnings:corpus.warnings});
      if(once)return result;
      await new Promise(resolve=>{const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',finish);resolve();};const timer=setTimeout(finish,30000);signal?.addEventListener('abort',finish,{once:true});});
      if(!lease())throw Error('面经索引锁失效');
    }while(!signal?.aborted);
  }catch(error){await report({status:signal?.aborted?'paused':'blocked',error:String(error.message).slice(0,240)});throw error;}
  finally{if(acquired)index.db.prepare("DELETE FROM leases WHERE name='worker' AND owner=?").run(owner);index.close();}
}
export async function ensureInterviewIndexWorker(dataDir){
  const status=await interviewIndexStatus(dataDir);if(status.status==='blocked')return {started:false,blocked:true};
  const directory=interviewIndexDirectory(dataDir),index=openInterviewIndex(directory);let lease;try{lease=index.db.prepare("SELECT * FROM leases WHERE name='worker'").get();}finally{index.close();}
  if(lease?.expires>Date.now())return {started:false};
  const log=await fs.open(path.join(directory,'worker.log'),'a');
  try{const child=spawn(process.execPath,[import.meta.filename,'--data-dir',dataDir],{detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});child.unref();return {started:true,pid:child.pid};}finally{await log.close();}
}
export function startInterviewIndexWatchdog(dataDir){const tick=()=>ensureInterviewIndexWorker(dataDir).catch(e=>console.error('[面经混合索引]',e.message));void tick();const timer=setInterval(tick,60000);timer.unref();return ()=>clearInterval(timer);}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const args=process.argv.slice(2),position=args.indexOf('--data-dir');if(position<0||!args[position+1])throw Error('需要 --data-dir');
  const controller=new AbortController();for(const s of ['SIGTERM','SIGINT'])process.once(s,()=>controller.abort());
  runInterviewIndex(path.resolve(args[position+1]),{once:args.includes('--once'),retry:args.includes('--retry'),signal:controller.signal,onProgress:s=>console.log(JSON.stringify(s))}).catch(e=>{console.error(e.message);process.exitCode=1;});
}
