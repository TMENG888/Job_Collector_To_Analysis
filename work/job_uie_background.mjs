import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createUieExtractor} from './matching_uie.mjs';
import {openJobUieStore,jobUieStoreVersion,readJobUieProfiles} from './job_uie_store.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';
import {textcnnEngine,textcnnIdentity,readTextcnnProfiles} from './job_textcnn.mjs';
import {semanticIndexStatus} from './job_semantic_background.mjs';

const root=path.resolve(import.meta.dirname,'..');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export async function readBackgroundConfig(dataDir){
 let c;try{c=JSON.parse(await fs.readFile(path.join(dataDir,'job-uie-background.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(c.version!==jobUieStoreVersion||!path.isAbsolute(c.directory||'')||!path.isAbsolute(c.modelDir||''))throw Error('后台UIE配置无效');
 if(c.engine!==undefined&&c.engine!==textcnnEngine)throw Error('不支持的岗位提取引擎');
 if(c.workers!==undefined&&(!Number.isInteger(c.workers)||c.workers<1||c.workers>3||c.workers*(c.threads||4)>12))throw Error('TextCNN工作进程或总线程数无效');
 if(c.engine===textcnnEngine&&c.inferenceBatchSize!==undefined&&(!Number.isInteger(c.inferenceBatchSize)||c.inferenceBatchSize<1||c.inferenceBatchSize>1024))throw Error('TextCNN推理批次无效');
 if(c.batchSize!==undefined&&(!Number.isInteger(c.batchSize)||c.batchSize<1||c.batchSize>128)||c.threads!==undefined&&(!Number.isInteger(c.threads)||c.threads<1||c.threads>8))throw Error('UIE批次或线程数无效');
 if(c.qualificationModelDir!==undefined&&!path.isAbsolute(c.qualificationModelDir))throw Error('资格模型路径无效');
 return {...c,profileDatabase:path.join(c.directory,'profiles.sqlite'),python:c.python||path.join(root,'work/wordcloud_uie_env/Scripts/python.exe')};
}
export async function backgroundUieStatus(dataDir){
 const config=await readBackgroundConfig(dataDir);if(!config)return {enabled:false};
 let status;try{status=JSON.parse(await fs.readFile(path.join(config.directory,'status.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 return {enabled:config.enabled!==false,modelDir:config.modelDir,qualificationModelDir:config.qualificationModelDir||null,threads:config.threads||4,profileDatabase:config.profileDatabase,...status,heartbeat_stale:!status||Date.now()-Date.parse(status.heartbeat_at)>120000,semanticIndex:await semanticIndexStatus(dataDir)};
}
export async function backgroundJobProfile(dataDir,key){
 if(typeof key!=='string'||!key.trim()||key.length>200)throw Error('岗位key无效');
 const c=await readBackgroundConfig(dataDir);if(!c)return {enabled:false};
 const source=new DatabaseSync(knowledgeDatabasePath(dataDir),{readOnly:true});let row;try{row=source.prepare('SELECT content_hash,raw FROM jobs WHERE job_key=?').get(key);}finally{source.close();}
 if(!row)return {found:false,key};const raw=JSON.parse(row.raw);
 const identity=c.engine===textcnnEngine?await textcnnIdentity(c.modelDir):await createUieExtractor({directory:c.directory,modelDir:c.modelDir,fields:['skills','tasks']}).signature();
 const result=(c.engine===textcnnEngine?readTextcnnProfiles:readJobUieProfiles)({database:c.profileDatabase,identity,jobs:[{key,content_hash:row.content_hash,description:raw.job_description||raw['岗位描述']||''}]});
 return {found:true,key,modelDir:c.modelDir,...result};
}
export async function ensureBackgroundUie(dataDir){
 const config=await readBackgroundConfig(dataDir);if(!config||config.enabled===false)return {started:false};
 await fs.mkdir(config.directory,{recursive:true});
 try{const lock=JSON.parse(await fs.readFile(path.join(config.directory,'worker.lock'),'utf8'));process.kill(lock.pid,0);return {started:false,pid:lock.pid};}catch(e){if(!['ENOENT','ESRCH'].includes(e.code)&&!(e instanceof SyntaxError))throw e;}
 const log=await fs.open(path.join(config.directory,'worker.log'),'a');
 try{const child=spawn(process.execPath,[path.join(root,'work/job_uie_background.mjs'),'--data-dir',dataDir],{detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});child.unref();return {started:true,pid:child.pid};}finally{await log.close();}
}
export function startBackgroundUieWatchdog(dataDir){
 const tick=()=>ensureBackgroundUie(dataDir).catch(e=>console.error('[后台UIE]',e.message));void tick();const timer=setInterval(tick,60000);timer.unref();return ()=>clearInterval(timer);
}
export function createStreamingUie(config){
 const child=spawn(config.python,['-B','-u',path.join(root,'work/matching_uie_worker.py'),'--model',config.modelDir,'--stream','--fields',(config.fields||['skills','tasks']).join(','),'--isolate-errors','--threads',String(config.threads||4)],{windowsHide:true,env:{...process.env,TEMP:path.join(config.directory,'temp'),TMP:path.join(config.directory,'temp'),PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','pipe']});
 let pending=null,buffer='',dead=null,stderr='';const decoder=new StringDecoder('utf8');
 function fail(e){dead=e;if(pending){clearTimeout(pending.timer);pending.reject(e);pending=null;}}
 child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-1500);});
 child.once('error',fail);child.once('close',code=>fail(Error('UIE进程退出 '+code+' '+stderr)));
 child.stdin.on('error',fail);
 child.stdout.on('data',chunk=>{
  buffer+=decoder.write(chunk);let i;
  while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(!line.trim())continue;
   try{const row=JSON.parse(line);if(!pending||!pending.keys.delete(row.key))throw Error('UIE返回未知或重复记录');pending.onResult(row);pending.done++;
    if(!pending.keys.size){const p=pending;pending=null;clearTimeout(p.timer);p.resolve(p.done);}
   }catch(e){fail(e);child.kill();}
  }
 });
 return {async extract(docs,onResult){
  if(dead)throw dead;if(pending)throw Error('UIE批次重叠');if(!docs.length)return 0;
  return new Promise((resolve,reject)=>{pending={keys:new Set(docs.map(d=>d.key)),done:0,onResult,resolve,reject,timer:setTimeout(()=>{fail(Error('UIE批次超时'));child.kill();},300000)};child.stdin.write(docs.map(d=>JSON.stringify(d)).join('\n')+'\n');});
 },close(){child.kill();}};
}
async function acquireLock(directory){
 const file=path.join(directory,'worker.lock');
 for(let attempt=0;attempt<2;attempt++){
  try{const h=await fs.open(file,'wx');await h.writeFile(JSON.stringify({pid:process.pid,created_at:new Date().toISOString()}));await h.close();return file;}
  catch(e){if(e.code!=='EEXIST')throw e;let owner;
   try{owner=JSON.parse(await fs.readFile(file,'utf8'));}catch{return null;}
   try{process.kill(owner.pid,0);return null;}catch(e){if(e.code!=='ESRCH')return null;}
   // Delete only a dead worker's lock, never a database or a live worker's lock.
   let reaper;try{reaper=await fs.open(file+'.reap','wx');}catch(e){if(e.code==='EEXIST')return null;throw e;}
   try{const current=JSON.parse(await fs.readFile(file,'utf8'));if(current.pid===owner.pid&&current.created_at===owner.created_at)await fs.unlink(file);}
   catch(e){if(e.code!=='ENOENT')throw e;}finally{await reaper.close();await fs.unlink(file+'.reap');}
  }
 }
 return null;
}
export async function runBackgroundUie(dataDir,{once=false}={}){
 const config=await readBackgroundConfig(dataDir);if(!config||config.enabled===false)return;
 if(config.engine===textcnnEngine){
  await fs.mkdir(path.join(config.directory,'temp'),{recursive:true});
  const child=spawn(config.python,['-B','-u',path.join(root,'work/job_textcnn_background.py'),'--data-dir',dataDir,...(once?['--once']:[])],{windowsHide:true,env:{...process.env,TEMP:path.join(config.directory,'temp'),TMP:path.join(config.directory,'temp'),PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'},stdio:'inherit'});
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});if(code!==0)throw Error('TextCNN后台进程退出 '+code);return;
 }
 await fs.mkdir(path.join(config.directory,'temp'),{recursive:true});const lock=await acquireLock(config.directory);if(!lock)return;
 let store,worker,qualificationWorker,stopping=false,lastError=null;const stop=()=>{stopping=true;worker?.close();qualificationWorker?.close();};process.once('SIGTERM',stop);process.once('SIGINT',stop);
 try{
  const identity=await createUieExtractor({directory:config.directory,modelDir:config.modelDir,fields:['skills','tasks']}).signature();
  const qualificationIdentity=config.qualificationModelDir?await createUieExtractor({directory:config.directory,modelDir:config.qualificationModelDir,fields:['qualifications']}).signature():null;
  store=openJobUieStore(config.profileDatabase,identity,{qualificationIdentity});store.recover();
  const source=knowledgeDatabasePath(dataDir);let scanFinished=false,nextScan=0;
  const publish=async()=>{const s=store.status(),q=s.qualification?.jobs||{};return writeJsonAtomic(path.join(config.directory,'status.json'),{...s,status:stopping?'stopped':lastError?'error':s.jobs.pending||s.jobs.processing||q.pending||q.processing?'extracting':s.jobs.failed||q.failed?'partial':'watching',pid:process.pid,modelDir:config.modelDir,qualificationModelDir:config.qualificationModelDir||null,threads:config.threads||4,source_database:source,heartbeat_at:new Date().toISOString(),error:lastError});};
  let publishing=false;const heartbeat=setInterval(()=>{if(publishing)return;publishing=true;publish().catch(e=>console.error(e.message)).finally(()=>{publishing=false;});},15000);heartbeat.unref();
  try{
   while(!stopping){
    try{
     const fresh=await readBackgroundConfig(dataDir);if(!fresh||fresh.enabled===false||fresh.modelDir!==config.modelDir||fresh.directory!==config.directory||fresh.qualificationModelDir!==config.qualificationModelDir||fresh.threads!==config.threads||fresh.batchSize!==config.batchSize)break;
     if(Date.now()>=nextScan){
      for(let n=0;n<8&&!stopping;n++){const p=store.scan(source,1000);if(p.complete){scanFinished=true;nextScan=Date.now()+60000;break;}}
     }
     const batch=store.claim(config.batchSize||32);
     if(batch.length){
      worker??=createStreamingUie(config);const remaining=new Set(batch.map(d=>d.key));
      try{await worker.extract(batch,row=>{store.save(row);remaining.delete(row.key);});}
      catch(e){if(!stopping)for(const key of remaining)store.save({key,error:e.message});worker.close();worker=null;throw e;}
     }
     const qualificationBatch=store.claimQualifications((config.batchSize||32)*2,batch.map(d=>d.key));
     if(qualificationBatch.length){
      qualificationWorker??=createStreamingUie({...config,modelDir:config.qualificationModelDir,fields:['qualifications']});const remaining=new Set(qualificationBatch.map(d=>d.key));
      try{await qualificationWorker.extract(qualificationBatch,row=>{store.saveQualifications(row);remaining.delete(row.key);});}
      catch(e){if(!stopping)for(const key of remaining)store.saveQualifications({key,error:e.message});qualificationWorker.close();qualificationWorker=null;throw e;}
     }
     lastError=null;await publish();
     if(once&&scanFinished&&!batch.length&&!qualificationBatch.length)break;
     if(!batch.length&&!qualificationBatch.length)await sleep(scanFinished?5000:100);
    }catch(e){lastError=e.message;console.error(new Date().toISOString(),lastError);await publish().catch(()=>{});if(once)throw e;await sleep(10000);}
   }
  }finally{clearInterval(heartbeat);stopping=true;await publish().catch(()=>{});}
 }finally{worker?.close();qualificationWorker?.close();store?.close();process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);await fs.unlink(lock).catch(()=>{});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const {values}=parseArgs({options:{'data-dir':{type:'string'},once:{type:'boolean'}}});if(!values['data-dir'])throw Error('需要 --data-dir');await runBackgroundUie(path.resolve(values['data-dir']),{once:values.once});}
