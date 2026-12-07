import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {inflateSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';
import {validateUieProfile} from './matching_uie.mjs';
export const textcnnEngine='textcnn-jd-three-fields-v1';
export const textcnnBackend='textcnn-jd-store-v1';
const root=path.resolve(import.meta.dirname,'..');
const hash=text=>createHash('sha256').update(text).digest('hex');
const identities=new Map();
export async function textcnnIdentity(modelDir){
 const files=['model.pt','config.json','tokenizer/config.json','tokenizer/vocab.txt','tokenizer/tokenizer_config.json','tokenizer/special_tokens_map.json'].map(f=>path.join(modelDir,f));files.push(path.join(root,'work/job_textcnn_worker.py'));
 const stats=await Promise.all(files.map(async f=>{const s=await fsp.stat(f);return [f,s.size,s.mtimeMs];}));const key=JSON.stringify(stats);
 if(!identities.has(key))identities.set(key,(async()=>{const h=createHash('sha256');for(const file of files)h.update(await fsp.readFile(file));return textcnnEngine+':'+h.digest('hex');})());
 return identities.get(key);
}
export function validateTextcnnProfile(p,text){
 if(p?.version!==textcnnEngine)throw Error('TextCNN提取版本不符');
 const valid=validateUieProfile(p,text,{fields:['skills','tasks','education']});
 return {...valid,version:textcnnEngine,model_identity:p.model_identity,field_semantics:p.field_semantics,fragment_count:p.fragment_count,target_truncated:p.target_truncated};
}
export function readTextcnnProfiles({database,identity,jobs}){
 const counts={total:jobs.length,indexed:0,empty:0,failed:0,stale:0,missing:0},profiles={},qualification_profiles={},field_states={};
 if(!fs.existsSync(database))return {profiles,counts:{...counts,missing:jobs.length},version:textcnnEngine};
 const db=new DatabaseSync(database,{readOnly:true});db.exec('PRAGMA busy_timeout=5000');let created_at=null;
 try{
  if(db.prepare("SELECT value FROM metadata WHERE key='identity'").get()?.value!==identity)throw Error('TextCNN模型版本与提取库不符');
  const read=db.prepare('SELECT j.content_hash,j.body_hash,d.status,d.profile,d.updated_at FROM jobs j JOIN documents d USING(source_hash) WHERE j.job_key=?');
  for(const j of jobs){
   const r=read.get(j.key);if(!r){counts.missing++;continue;}
   if(r.body_hash!==hash(j.description||'')||j.content_hash&&j.content_hash!==r.content_hash){counts.stale++;continue;}
   field_states[j.key]={skills:r.status,tasks:r.status,education:r.status,qualifications:r.status};
   if(r.status==='failed'){counts.failed++;continue;}
   if(!['ready','empty','empty_source'].includes(r.status)){counts.missing++;continue;}
   const p=r.profile?validateTextcnnProfile(JSON.parse(inflateSync(r.profile).toString('utf8')),j.description):{skills:[],tasks:[],education:[],version:textcnnEngine};
   if(p.model_identity&&p.model_identity!==identity)throw Error('TextCNN结果身份不符');
   const quoted=values=>values.map(s=>({...s,quote:s.text,name:s.text}));
   // Compatibility channel: only education/major, never invent an experience span from the merged class.
   const q=quoted(p.education);qualification_profiles[j.key]={qualifications:q,identity,updated_at:r.updated_at,scope:'education_major'};
   profiles[j.key]={...p,skills:quoted(p.skills),tasks:quoted(p.tasks),education:q,qualifications:q,qualification_status:q.length?'ready':'empty',qualification_identity:identity,qualification_scope:'education_major',source:'textcnn-all-jobs-background'};
   if(r.status==='ready')counts.indexed++;else counts.empty++;
   if(!created_at||r.updated_at>created_at)created_at=r.updated_at;
  }
  return {profiles,counts,qualification_profiles,field_states,qualification_identity:identity,version:textcnnEngine,extraction_identity:identity,uie_identity:identity,created_at};
 }finally{db.close();}
}
export function createStoredTextcnnExtractor({database,identity}){
 return {signature:async()=>identity+':stored-three-fields-v1',async extract(docs,{signal,onProgress=async()=>{}}={}){
  signal?.throwIfAborted();if(docs.some(d=>d.kind!=='jd'))throw Error('TextCNN模型仅验证过JD，不能用于简历');
  const r=readTextcnnProfiles({database,identity,jobs:docs.map(d=>({key:d.key,description:d.text}))});
  await onProgress({stage:'jd-extraction',done:docs.length,total:docs.length,reused:Object.keys(r.profiles).length,message:'正在复用TextCNN岗位职责、技能经验与学历专业原文'});
  return {...r,reused:Object.keys(r.profiles).length,extracted:0};
 }};
}
export function createTextcnnExtractor({modelDir,directory,profileDatabase,threads=4,python=path.join(root,'work/wordcloud_uie_env/Scripts/python.exe')}){
 return {signature:()=>textcnnIdentity(modelDir),async extract(docs,{signal,onProgress=async()=>{},isolateFailures=false}={}){
  signal?.throwIfAborted();if(new Set(docs.map(d=>d.key)).size!==docs.length||docs.some(d=>d.kind!=='jd'||typeof d.text!=='string'))throw Error('TextCNN输入必须为不重复的JD');
  if(!docs.length)return {profiles:{},failures:[],reused:0,extracted:0};
  const profiles={},failures=[],missing=[],signature=await textcnnIdentity(modelDir);
  if(profileDatabase&&fs.existsSync(profileDatabase)){
   const db=new DatabaseSync(profileDatabase,{readOnly:true});db.exec('PRAGMA busy_timeout=5000');
   try{
    if(db.prepare("SELECT value FROM metadata WHERE key='identity'").get()?.value!==signature)throw Error('TextCNN共享库模型身份不符');
    const read=db.prepare('SELECT status,profile FROM documents WHERE source_hash=?');
    for(const doc of docs){const r=read.get(hash((doc.title||'')+'\0'+doc.text));if(r&&['ready','empty','empty_source'].includes(r.status)){const raw=r.profile?JSON.parse(inflateSync(r.profile).toString('utf8')):{skills:[],tasks:[],education:[],version:textcnnEngine,model_identity:signature};profiles[doc.key]=validateTextcnnProfile(raw,doc.text);}else missing.push(doc);}
   }finally{db.close();}
  }else missing.push(...docs);
  const reused=Object.keys(profiles).length;
  await onProgress({stage:'jd-extraction',done:reused,total:docs.length,reused,message:'正在复用TextCNN共享三字段，未命中内容再批量提取'});
  if(!missing.length)return {profiles,failures,reused,extracted:0,identity:signature};
  const temp=path.join(directory,'temp');await fsp.mkdir(temp,{recursive:true});
  const child=spawn(python,['-B','-u',path.join(root,'work/job_textcnn_worker.py'),'--model',modelDir,'--threads',String(threads)],{windowsHide:true,env:{...process.env,TEMP:temp,TMP:temp,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','pipe']});
  let buffer='',pending=null,dead=null,stderr='';const decoder=new StringDecoder('utf8');
  const fail=e=>{dead=e;if(pending){clearTimeout(pending.timer);pending.reject(e);pending=null;}};
  child.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-2000);});child.on('error',fail);child.stdin.on('error',fail);child.on('close',code=>fail(Error('TextCNN进程退出 '+code+' '+stderr)));
  child.stdout.on('data',b=>{buffer+=decoder.write(b);let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(!line.trim())continue;try{const rows=JSON.parse(line);if(!pending)throw Error('TextCNN返回未知批次');const p=pending;pending=null;clearTimeout(p.timer);p.resolve(rows);}catch(e){fail(e);child.kill();}}});
  const abort=()=>{fail(signal.reason||Error('TextCNN提取取消'));child.kill();};signal?.addEventListener('abort',abort,{once:true});
  try{
   for(let offset=0;offset<missing.length;offset+=64){
    signal?.throwIfAborted();if(dead)throw dead;const batch=missing.slice(offset,offset+64);
    const rows=await new Promise((resolve,reject)=>{pending={resolve,reject,timer:setTimeout(()=>{fail(Error('TextCNN批次超时'));child.kill();},300000)};child.stdin.write(JSON.stringify(batch)+'\n');});
    if(!Array.isArray(rows)||rows.length!==batch.length||new Set(rows.map(r=>r.key)).size!==batch.length)throw Error('TextCNN返回记录不完整');
    for(const row of rows){const doc=batch.find(d=>d.key===row.key);if(!doc)throw Error('TextCNN返回未知岗位');try{if(row.error)throw Error(row.error);profiles[row.key]=validateTextcnnProfile(row.profile,doc.text);}catch(e){if(!isolateFailures)throw e;failures.push({key:row.key,error:e.message});}}
    await onProgress({stage:'jd-extraction',done:reused+offset+batch.length,total:docs.length,reused,message:'正在用TextCNN提取岗位三字段'});
   }
   return {profiles,failures,reused,extracted:missing.length,identity:signature};
  }finally{signal?.removeEventListener('abort',abort);child.kill();}
 }};
}
