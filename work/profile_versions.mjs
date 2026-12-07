import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {writeJsonAtomic} from './collector_storage.mjs';
const read=async f=>{try{return JSON.parse(await fs.readFile(f,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export function createProfileVersions({directory,readRun,readProfile,now=()=>new Date().toISOString()}){
 const root=path.join(directory,'profile-versions');
 async function current(id){
  const run=await readRun(id),sessionId=run.sessionId||run.id,head=await read(path.join(root,sessionId,'head.json'));
  if(head){const version=await read(path.join(root,sessionId,head.version+'.json'));if(!version||hash(version.profile)!==head.hash)throw Error('画像版本校验失败');return {...head,profile:version.profile,sessionId};}
  // Older apps pointed the workspace at a failed revision; find the latest valid profile instead.
  const ids=await read(path.join(directory,'index.json'))||[id];
  for(const candidate of [...new Set([ ...ids,id])]){
   const r=await readRun(candidate).catch(()=>null);if(!r||(r.sessionId||r.id)!==sessionId)continue;
   const profile=await readProfile(r.id);if(profile)return {version:'run-'+r.id+'-'+hash(profile).slice(0,12),revision:r.revision||1,baseRunId:r.id,sessionId,profile};
  }
  throw Error('尚未建立可用画像，请先上传简历');
 }
 async function commit(id,{baseVersion,profile,changes,message,usage,attemptId}){
  const initial=await current(id),dir=path.join(root,initial.sessionId);await fs.mkdir(dir,{recursive:true});
  const lock=await fs.open(path.join(dir,'write.lock'),'wx').catch(()=>{throw Error('画像正在保存，请稍后重试');});
  try{
   const latest=await current(id);if(latest.version!==baseVersion)throw Error('画像已有新版本，本次草稿未覆盖，请基于新版本重试');
   const version=randomUUID(),value={version,revision:latest.revision+1,parentVersion:latest.version,baseRunId:latest.baseRunId,createdAt:now(),profile,changes,message,usage,attemptId};
   const file=path.join(dir,version+'.json');await writeJsonAtomic(file,value);
   const saved=await read(file);if(hash(saved.profile)!==hash(profile)||hash(saved.changes)!==hash(changes))throw Error('画像保存核对失败，原版本保留');
   const head={version,revision:value.revision,baseRunId:latest.baseRunId,hash:hash(profile),updatedAt:now()};
   await writeJsonAtomic(path.join(dir,'head.json'),head);
   return {...head,sessionId:latest.sessionId,profile:saved.profile};
  }finally{await lock.close();await fs.unlink(path.join(dir,'write.lock'));}
 }
 return {current,commit};
}
