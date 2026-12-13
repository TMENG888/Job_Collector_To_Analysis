import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {writeJsonAtomic} from './collector_storage.mjs';
const read=async file=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
export const profileHash=p=>createHash('sha256').update(JSON.stringify(p)).digest('hex');
export function profileSourcesPreserved(version,versions){
 if(!version)return false;
 const prior=versions.find(v=>v.id===version.parent);
 const singleDocument=version.sources?.length===1&&version.sources[0].kind==='document';
 if(!prior)return singleDocument;
 if(singleDocument&&JSON.stringify(version.sources)!==JSON.stringify(prior.sources))return true;
 const withoutPolicy=p=>{const copy=structuredClone(p);delete copy.matching_policy;return JSON.stringify(copy);};
 const onlyPolicy=JSON.stringify(version.sources)===JSON.stringify(prior.sources)&&withoutPolicy(version.profile)===withoutPolicy(prior.profile);
 const additive=version.changes?.length>0&&version.changes.every(c=>c.op==='add')&&version.sources?.length===prior.sources?.length+1&&JSON.stringify(version.sources.slice(0,-1))===JSON.stringify(prior.sources);
 return (onlyPolicy||additive)&&profileSourcesPreserved(prior,versions);
}
const uuid=/^[a-f0-9-]{36}$/;
// One library per configured local-user matching directory. No user ID supplied by a model.
export function createProfileLibrary({directory,now=()=>new Date().toISOString()}){
 const root=path.join(directory,'profiles');
 const file=id=>{if(!uuid.test(id||''))throw Error('画像ID无效');return path.join(root,id+'.json');};
 async function record(id){const r=await read(file(id));if(!r||r.deletedAt)throw Error('画像不存在或已删除');return r;}
 const brief=r=>({profile_id:r.id,name:r.name,target_role:r.role,profile_role:r.versions.find(v=>v.id===r.current)?.profile?.target_role||'',purpose:r.purpose||null,current_version:r.current,updated_at:r.updated,legacy_session:r.legacySession||null,source_names:[...new Set((r.versions.find(v=>v.id===r.current)?.sources||[]).map(s=>s.name).filter(Boolean))],source_material_ids:[...new Set((r.versions.find(v=>v.id===r.current)?.sources||[]).flatMap(s=>s.material_ids||[]))],versions:r.versions.map(v=>({version:v.id,revision:v.revision,parent_version:v.parent,created_at:v.createdAt,summary:v.message.slice(0,160)}))});
 async function list(){await fs.mkdir(root,{recursive:true});const names=await fs.readdir(root);const rows=[];for(const n of names)if(n.endsWith('.json')){const r=await read(path.join(root,n));if(r?.id&&!r.deletedAt)rows.push(brief(r));}return rows.sort((a,b)=>b.updated_at.localeCompare(a.updated_at)||a.profile_id.localeCompare(b.profile_id));}
 async function get(id,version='current'){
  const r=await record(id);let key=version==='current'||!version?r.current:version;
  if(key==='previous'){const head=r.versions.find(v=>v.id===r.current);key=head?.parent;if(!key)throw Error('这份画像没有上一次修改前的版本');}
  const v=r.versions.find(v=>v.id===key);if(!v||profileHash(v.profile)!==v.hash)throw Error('画像版本不存在或校验失败');
  return {profile_id:r.id,name:r.name,target_role:r.role,version:v.id,revision:v.revision,current_version:r.current,hash:v.hash,profile:structuredClone(v.profile),sources:structuredClone(v.sources),evidence_sources_preserved:profileSourcesPreserved(v,r.versions),updatedAt:v.createdAt};
 }
 async function create({name,role,profile,sources=[],message='',requestId,legacySession}){
  await fs.mkdir(root,{recursive:true});
  // Serialise directory creation, including adoption and idempotency, across processes.
  const lock=await fs.open(path.join(root,'create.lock'),'wx').catch(()=>{throw Error('画像目录正在更新，请稍后重试');});
  try{
   for(const n of await fs.readdir(root))if(n.endsWith('.json')){
    const r=await read(path.join(root,n));if(!r?.id)continue;
    if(requestId&&r.requestId===requestId||legacySession&&r.legacySession===legacySession){
     // Keep only an identity tombstone after deletion so legacy adoption cannot resurrect it.
     if(r.deletedAt){if(legacySession)return null;throw Error('该请求创建的画像已删除，请重新创建');}
     return get(r.id);
    }
   }
   const id=randomUUID(),version=randomUUID(),time=now(),r={id,name:String(name||role||'人才画像').slice(0,100),role:role||'',created:time,updated:time,current:version,requestId,legacySession,versions:[{id:version,revision:1,parent:null,createdAt:time,profile,hash:profileHash(profile),sources,message,changes:[]}]};
   await writeJsonAtomic(file(id),r);return get(id);
  }finally{await lock.close();await fs.unlink(path.join(root,'create.lock'));}
 }
 async function commit({id,baseVersion,profile,sources,changes=[],message='',requestId}){
  const lock=await fs.open(file(id)+'.lock','wx').catch(()=>{throw Error('画像正在保存，请稍后重试');});
  try{
   const r=await record(id),prior=r.versions.find(v=>requestId&&v.requestId===requestId);if(prior)return get(id,prior.id);
   if(r.current!==baseVersion)throw Error('画像已有新版本，本次草稿未覆盖，请重试');
   const version=randomUUID(),head=r.versions.find(v=>v.id===r.current),v={id:version,parent:baseVersion,revision:head.revision+1,profile,hash:profileHash(profile),sources:sources||head.sources,changes,message,requestId,createdAt:now()};
   r.versions.push(v);r.current=version;r.updated=v.createdAt;await writeJsonAtomic(file(id),r);return get(id);
  }finally{await lock.close();await fs.unlink(file(id)+'.lock');}
 }
 async function remove({id,baseVersion}){
  if(!baseVersion)throw Error('缺少画像版本，请刷新后重试');
  const lock=await fs.open(file(id)+'.lock','wx').catch(()=>{throw Error('画像正在保存，请稍后重试');});
  try{
   const r=await read(file(id));if(!r)throw Error('画像不存在');
   if(r.deletedAt)return {profile_id:id,deleted:true};
   if(r.current!==baseVersion)throw Error('画像已更新，请刷新核对后再删除');
   await writeJsonAtomic(file(id),{id:r.id,deletedAt:now(),legacySession:r.legacySession,requestId:r.requestId});
   return {profile_id:id,deleted:true};
  }finally{await lock.close();await fs.unlink(file(id)+'.lock');}
 }
 return {list,get,create,commit,remove};
}
