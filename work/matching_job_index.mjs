import fs from 'node:fs/promises';
import path from 'node:path';
import {createUieExtractor,validateUieProfile} from './matching_uie.mjs';
import {matchHash} from './resume_matching_contract.mjs';
import {jdRetrievalTexts,vectorTextChunks} from './resume_vector_matching.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';
import {readJobUieProfiles,jobUieStoreVersion} from './job_uie_store.mjs';
import {textcnnBackend,textcnnIdentity,readTextcnnProfiles,createTextcnnExtractor} from './job_textcnn.mjs';
export const fullJobIndexVersion='published-uie-dual-index-v1';
const modelIdentities=new Map();
async function currentIdentity(config){
 if(config.backend===textcnnBackend)return textcnnIdentity(config.modelDir);
 const stats=await Promise.all(['config.json','vocab.txt','model.safetensors','uie-domain.json'].map(async f=>{const s=await fs.stat(path.join(config.modelDir,f));return [f,s.size,s.mtimeMs];}));
 const key=JSON.stringify([config.modelDir,stats]);
 if(!modelIdentities.has(key))modelIdentities.set(key,createUieExtractor({directory:config.directory,modelDir:config.modelDir,fields:['skills','tasks']}).signature());
 return modelIdentities.get(key);
}
const indexFile=(directory,role)=>path.join(directory,'roles',matchHash(role)+'.json');
export async function fullJobIndexConfig(dataDir){
 if(!dataDir)return null;
 let c;try{c=JSON.parse(await fs.readFile(path.join(dataDir,'matching-job-index.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(c.version!==fullJobIndexVersion||!path.isAbsolute(c.directory||'')||!path.isAbsolute(c.modelDir||''))throw Error('全量岗位画像索引配置无效');
 return c;
}
export function createConfiguredJobExtractor(config){
 return config.backend===textcnnBackend?createTextcnnExtractor(config):createUieExtractor({...config,fields:['skills','tasks']});
}
export function createFullJobIndex({directory,modelDir,embeddings,workers=1,backend,profileDatabase,uie=createConfiguredJobExtractor({directory,modelDir,backend,profileDatabase})}){
 async function build({role,jobs,publication,signal,onProgress=async()=>{}}){
  await fs.mkdir(path.join(directory,'roles'),{recursive:true});
  const file=indexFile(directory,role),lock=await fs.open(file+'.lock','wx').catch(()=>{throw Error('该方向全量索引正在构建');});
  const stateFile=file+'.state.json',started=new Date().toISOString();
  try{
   if(new Set(jobs.map(j=>j.key)).size!==jobs.length)throw Error('全量索引岗位ID重复');
   const docs=new Map(),rows={};
   for(const j of jobs){const bodyHash=matchHash(j.description||''),hash=backend===textcnnBackend?matchHash((j.job_name||'')+'\0'+(j.description||'')):bodyHash;rows[j.key]={source_hash:bodyHash,document_key:hash,content_hash:j.content_hash};if(j.description?.trim())docs.set(hash,{key:hash,kind:'jd',text:j.description,title:j.job_name||''});else rows[j.key].error='岗位正文为空';}
   const identity=await uie.signature();
   await writeJsonAtomic(stateFile,{status:'extracting',role,total:jobs.length,unique_documents:docs.size,started,model:identity});
   if(!Number.isInteger(workers)||workers<1||workers>4)throw Error('UIE并行批次数需为1至4');
   const groups=Array.from({length:Math.min(workers,docs.size||1)},()=>[]);[...docs.values()].forEach((d,i)=>groups[i%groups.length].push(d));
   const progress=groups.map(()=>({done:0,reused:0})),local=new AbortController(),combined=signal?AbortSignal.any([signal,local.signal]):local.signal;
   const tasks=groups.map(async(group,i)=>{try{return await uie.extract(group,{signal:combined,isolateFailures:true,onProgress:async p=>{
    progress[i]=p;const combinedProgress={stage:'uie',done:progress.reduce((n,p)=>n+p.done,0),total:docs.size,reused:progress.reduce((n,p)=>n+(p.reused||0),0),message:'正在批量提取全量岗位技能与职责'};
    if(combinedProgress.done%50===0||combinedProgress.done===docs.size)await writeJsonAtomic(stateFile,{status:'extracting',role,started,...combinedProgress});await onProgress(combinedProgress);
   }});}catch(e){local.abort(e);throw e;}});
   const settled=await Promise.allSettled(tasks),failedTask=settled.find(r=>r.status==='rejected');if(failedTask)throw failedTask.reason;
   const extraction={profiles:Object.assign({},...settled.map(r=>r.value.profiles)),failures:settled.flatMap(r=>r.value.failures||[])};
   const errors=new Map((extraction.failures||[]).map(f=>[f.key,f.error]));
   let indexed=0,empty=0,failed=0;const texts=[];
   for(const j of jobs){
    const r=rows[j.key],p=extraction.profiles[r.document_key];
    if(!p){r.status='failed';r.error ||= errors.get(r.document_key)||'提取未完成';failed++;continue;}
    const valid=validateUieProfile(p,j.description);
    r.profile={...valid,...(backend===textcnnBackend?{version:p.version,qualifications:valid.education||[],qualification_scope:'education_major',field_semantics:p.field_semantics}:{}),source:backend===textcnnBackend?'textcnn-full-published-index':'uie-full-published-index',skills:valid.skills.map(s=>({...s,quote:s.text,name:s.text})),tasks:valid.tasks.map(s=>({...s,quote:s.text,name:s.text}))};
    const channels=jdRetrievalTexts(j,r.profile);
    if(!channels.skills.length&&!channels.tasks.length){r.status='empty';empty++;continue;}
    r.status='indexed';indexed++;
    for(const channel of ['skills','tasks'])texts.push(...vectorTextChunks(channels[channel]));
   }
   signal?.throwIfAborted();
   const counts={total:jobs.length,unique_documents:docs.size,indexed,empty,failed};
   await writeJsonAtomic(file+'.attempt.json',{role,publication,uie_identity:identity,started,counts,rows});
   await writeJsonAtomic(stateFile,{status:'embedding',role,started,...counts});
   const vector=await embeddings.embed(texts,{signal,textType:'document',onProgress});
   signal?.throwIfAborted();
   const manifest={version:fullJobIndexVersion,role,publication,modelDir,uie_identity:identity,embedding_identity:vector.identity||embeddings.identity,embedding_model:embeddings.model,vector_documents:texts.length,counts,rows,created_at:new Date().toISOString()};
   await writeJsonAtomic(file,manifest);
   await writeJsonAtomic(stateFile,{status:failed||empty?'partial':'ready',role,started,...counts,usage:vector.usage,completed:manifest.created_at});
   return {...counts,role,file,usage:vector.usage,embedding_encoded:vector.encoded,embedding_reused:vector.reused};
  }catch(e){await writeJsonAtomic(stateFile,{status:signal?.aborted?'cancelled':'failed',role,started,error:e.message});throw e;}
  finally{await lock.close();await fs.unlink(file+'.lock');}
 }
 return {build};
}
export async function loadFullJobProfiles({dataDir,role,jobs,embeddingIdentity}){
 const config=await fullJobIndexConfig(dataDir);if(!config)return null;
 if(config.backend===textcnnBackend){
  if(!path.isAbsolute(config.profileDatabase||''))throw Error('TextCNN岗位画像库路径无效');
  return {...readTextcnnProfiles({database:config.profileDatabase,identity:await currentIdentity(config),jobs}),role};
 }
 if(config.backend===jobUieStoreVersion){
  if(!path.isAbsolute(config.profileDatabase||''))throw Error('后台岗位画像库路径无效');
  return {...readJobUieProfiles({database:config.profileDatabase,identity:await currentIdentity(config),jobs}),role};
 }
 let m;try{m=JSON.parse(await fs.readFile(indexFile(config.directory,role),'utf8'));}catch(e){if(e.code==='ENOENT')throw Error('该方向尚未构建全量UIE岗位索引，请先运行批量准备任务');throw e;}
 if(m.version!==fullJobIndexVersion||m.role!==role||typeof m.modelDir!=='string'||path.resolve(m.modelDir)!==path.resolve(config.modelDir)||m.uie_identity!==await currentIdentity(config)||embeddingIdentity&&m.embedding_identity!==embeddingIdentity)throw Error('岗位画像或向量模型版本变化，请重建全量索引');
 const profiles={},counts={total:jobs.length,indexed:0,empty:0,failed:0,stale:0,missing:0};
 for(const j of jobs){
  const row=m.rows[j.key];if(!row){counts.missing++;continue;}
  if(row.source_hash!==matchHash(j.description||'')||row.content_hash&&row.content_hash!==j.content_hash){counts.stale++;continue;}
  if(row.status!=='indexed'){if(!['empty','failed'].includes(row.status))throw Error('岗位索引状态无效');counts[row.status]++;continue;}
  validateUieProfile(row.profile,j.description);profiles[j.key]=row.profile;counts.indexed++;
 }
 return {profiles,counts,version:fullJobIndexVersion,created_at:m.created_at,publication:m.publication,uie_identity:m.uie_identity};
}
