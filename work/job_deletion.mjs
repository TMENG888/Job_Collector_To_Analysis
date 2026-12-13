import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
import {processingDirectory} from './job_processing_cache.mjs';
import {dedupEnabled,flushJdDedup} from './jd_dedup.mjs';
import {parseChannelCsv} from './public_channel_csv.mjs';
import {createHash} from 'node:crypto';
import {classifierStorageDirectory} from './classifier-retirement.mjs';

const exists=(db,table)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
const open=file=>{const db=new DatabaseSync(file);db.exec('PRAGMA busy_timeout=10000');return db;};
const config=(dir,name)=>{try{return JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
export function ensureJobDeletionSchema(db){
 db.exec('CREATE TABLE IF NOT EXISTS job_deletions(job_key TEXT PRIMARY KEY,platform TEXT,job_id TEXT,deleted_at TEXT NOT NULL,status TEXT NOT NULL,plan TEXT NOT NULL)');
 // Background writers holding an old input batch may finish after a deletion.
 for(const table of ['jobs','jd_source_jobs','job_versions','labels','memberships','jd_source_memberships'])if(exists(db,table)){
  db.exec(`CREATE TRIGGER IF NOT EXISTS deletion_guard_${table} BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM job_deletions WHERE job_key=NEW.job_key) BEGIN SELECT RAISE(IGNORE); END`);
 }
}
export const isDeletedJob=(db,key)=>!!db.prepare('SELECT 1 FROM job_deletions WHERE job_key=?').get(key);
export function deletedJobKeys(database){
 if(!fs.existsSync(database))return new Set();
 const db=new DatabaseSync(database,{readOnly:true});try{return new Set(exists(db,'job_deletions')?db.prepare('SELECT job_key FROM job_deletions').all().map(r=>r.job_key):[]);}finally{db.close();}
}
export function scrubDeletedJobs(value,keys){
 if(!keys.size||!value||typeof value!=='object')return value;
 if(Array.isArray(value))return value.map(v=>scrubDeletedJobs(v,keys)).filter(v=>v!==undefined);
 if([value.key,value.job_key,value.knowledge_key,value.source_key].some(k=>keys.has(k)))return undefined;
 const next={};for(const [key,item] of Object.entries(value))if(!keys.has(key)){const clean=scrubDeletedJobs(item,keys);if(clean!==undefined)next[key]=clean;}return next;
}
const platformNames={job51:'前程无忧',zhaopin:'智联招聘',shixiseng:'实习僧',iguopin:'国聘',mohrss:'公共招聘网',jobonline:'就业在线'};
// Remove only an identified posting, never objects matching a title or body alone.
export function scrubDeletedPosting(value,plan,platform=''){
 if(!value||typeof value!=='object')return value;
 if(Array.isArray(value))return value.map(v=>scrubDeletedPosting(v,plan,platform)).filter(v=>v!==undefined);
 const p=value.platform||value['平台']||platform,normalized=platformNames[p]||p;
 const id=value.job_id??value['岗位ID']??value.uuid??value.positionNumber;
 if([value.key,value.job_key,value.knowledge_key,value.source_key].includes(plan.key)||normalized===plan.platform&&id!=null&&String(id)===plan.job_id)return undefined;
 const result={};for(const [k,v] of Object.entries(value)){
  if(k===plan.key||normalized===plan.platform&&k===plan.job_id)continue;
  const next=scrubDeletedPosting(v,plan,platform);if(next!==undefined)result[k]=next;
 }return result;
}
function replaceFile(file,content){const tmp=file+'.delete-'+randomUUID()+'.tmp';try{fs.writeFileSync(tmp,content);fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
function cleanSourceFiles(task,plan){
 if(!fs.existsSync(task.output_dir))return;
 const owner=config(task.output_dir,'任务归属.json');if(owner?.task_id!==task.task_id)throw Error('采集文件归属不一致');
 const files=new Set();
 for(const name of fs.readdirSync(task.output_dir))if(/(?:标准化数据\.csv|^最终合并数据\.(?:json|csv)$|^统一采集数据\.csv$)/.test(name))files.add(path.join(task.output_dir,name));
 const checkpoints=path.join(task.output_dir,'断点数据');
 const walk=dir=>{if(!fs.existsSync(dir))return;for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.isSymbolicLink())continue;const file=path.join(dir,e.name);if(e.isDirectory())walk(file);else if(e.name.endsWith('.json'))files.add(file);}};walk(checkpoints);
 for(const file of files){
  const inferred=Object.entries(platformNames).find(([code,name])=>path.relative(task.output_dir,file).includes(code)||path.relative(task.output_dir,file).includes(name))?.[1]||'';
  const raw=fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');
  if(file.endsWith('.csv')){
   const rows=parseChannelCsv(raw),kept=rows.filter(row=>scrubDeletedPosting(row,plan,inferred)!==undefined);
   if(kept.length===rows.length)continue;
   const headers=Object.keys(rows[0]||{}),cell=v=>'"'+String(v??'').replaceAll('"','""')+'"';
   replaceFile(file,[headers,...kept.map(r=>headers.map(h=>r[h]))].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n');
  }else{
   const value=JSON.parse(raw),clean=scrubDeletedPosting(value,plan,inferred);
   if(JSON.stringify(value)!==JSON.stringify(clean))replaceFile(file,JSON.stringify(clean??{}));
  }
 }
}
function cleanRuntimeJson(directory,plan){
 if(!fs.existsSync(directory))return;
 for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
  if(entry.isSymbolicLink()||['private','node_modules','model','models','usage'].includes(entry.name))continue;
  const file=path.join(directory,entry.name);
  if(entry.isDirectory())cleanRuntimeJson(file,plan);
  else if(entry.name.endsWith('.json')&&!['model.json','credentials.json','config.json'].includes(entry.name)){
   const raw=fs.readFileSync(file,'utf8');if(!raw.includes(plan.key))continue;
   const value=JSON.parse(raw),clean=scrubDeletedPosting(value,plan);
   if(JSON.stringify(value)!==JSON.stringify(clean))replaceFile(file,JSON.stringify(clean??{}));
  }
 }
}
function blockDerived(db,table,column,key){
 if(!exists(db,table))return;
 db.exec('CREATE TABLE IF NOT EXISTS deleted_job_keys(job_key TEXT PRIMARY KEY)');
 db.prepare('INSERT OR IGNORE INTO deleted_job_keys VALUES(?)').run(key);
 db.exec(`CREATE TRIGGER IF NOT EXISTS deletion_guard_${table} BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM deleted_job_keys WHERE job_key=NEW.${column}) BEGIN SELECT RAISE(IGNORE); END`);
 db.prepare(`DELETE FROM ${table} WHERE ${column}=?`).run(key);
}
function cleanDerived(file,key,kind){
 if(!file||!fs.existsSync(file))return;
 const db=open(file);db.exec('BEGIN IMMEDIATE');
 try{
  if(kind==='query'){
   const affected=exists(db,'members')?db.prepare('SELECT DISTINCT generation FROM members WHERE job_key=?').all(key):[];
   for(const table of ['facts','decisions','members'])blockDerived(db,table,'job_key',key);
   for(const {generation} of affected){
    const id=randomUUID();
    db.prepare('UPDATE members SET generation=? WHERE generation=?').run(id,generation);
    db.prepare('UPDATE publications SET generation=? WHERE generation=?').run(id,generation);
    db.prepare("UPDATE generations SET id=?,total=MAX(0,total-1),included=(SELECT count(*) FROM members WHERE generation=? AND decision='include'),review=(SELECT count(*) FROM members WHERE generation=? AND decision='review') WHERE id=?").run(id,id,id,generation);
   }
  }else if(kind==='profiles'){
   const hashes=exists(db,'jobs')?db.prepare('SELECT source_hash FROM jobs WHERE job_key=?').all(key):[];
   blockDerived(db,'jobs','job_key',key);
   for(const {source_hash} of hashes)if(!db.prepare('SELECT 1 FROM jobs WHERE source_hash=?').get(source_hash)){
    for(const table of ['documents','qualifications'])if(exists(db,table))db.prepare(`DELETE FROM ${table} WHERE source_hash=?`).run(source_hash);
   }
  }else if(kind==='semantic'){
   blockDerived(db,'jobs','key',key);
   // Shared vectors have no posting identity; the job/profile link is removed.
   if(exists(db,'metadata'))db.exec("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'");
  }else{
   blockDerived(db,'processed','job_key',key);
   blockDerived(db,'run_items','job_key',key);
   blockDerived(db,'run_members','job_key',key);
   blockDerived(db,'processed_versions','job_key',key);
   if(exists(db,'members'))blockDerived(db,'members','job_key',key);
  }
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}finally{db.close();}
}
function cleanNative(task,plan){
 const file=path.join(task.output_dir,'统一采集数据.sqlite');if(!fs.existsSync(file))return;
 const db=open(file);try{
  if(db.prepare('SELECT task_id FROM metadata').get()?.task_id!==task.task_id)throw Error('原始采集库归属不一致');
  db.exec('BEGIN IMMEDIATE');
  db.exec(`CREATE TABLE IF NOT EXISTS deleted_postings(platform TEXT,job_id TEXT,PRIMARY KEY(platform,job_id));
   CREATE TRIGGER IF NOT EXISTS deleted_postings_insert BEFORE INSERT ON jobs WHEN EXISTS(SELECT 1 FROM deleted_postings WHERE platform=NEW.platform AND job_id=NEW.job_id) BEGIN SELECT RAISE(IGNORE); END;
   CREATE TRIGGER IF NOT EXISTS deleted_postings_update BEFORE UPDATE ON jobs WHEN EXISTS(SELECT 1 FROM deleted_postings WHERE platform=NEW.platform AND job_id=NEW.job_id) BEGIN SELECT RAISE(IGNORE); END;`);
  db.prepare('INSERT OR IGNORE INTO deleted_postings VALUES(?,?)').run(plan.platform,plan.job_id);
  db.prepare('DELETE FROM jobs WHERE platform=? AND job_id=?').run(plan.platform,plan.job_id);
  db.exec('COMMIT');
 }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}finally{db.close();}
}
export function createJobDeletionService(dataDir){
 const filename=knowledgeDatabasePath(dataDir);
 function preview(key){
  if(typeof key!=='string'||!/^K[a-f0-9]{24}$/.test(key))throw Error('岗位标识无效');
  const db=open(filename);try{
   ensureJobDeletionSchema(db);
   const deleted=db.prepare('SELECT status FROM job_deletions WHERE job_key=?').get(key);
   if(deleted)return {key,deleted:true,status:deleted.status};
   const table=dedupEnabled(db)?'jd_source_jobs':'jobs',job=db.prepare(`SELECT * FROM ${table} WHERE job_key=?`).get(key);
   if(!job)throw Error('岗位不存在或已更新，请刷新列表');
   const raw=JSON.parse(job.raw);
   return {key,content_hash:job.content_hash,title:raw.job_name,company:raw.company_name||raw.company||'',platform:job.platform,job_id:job.job_id};
  }finally{db.close();}
 }
 async function remove({key,content_hash,confirmed}={}){
  if(confirmed!==true)throw Error('请确认删除该岗位');
  const view=preview(key),db=open(filename);let plan;
  try{
   const prior=db.prepare('SELECT * FROM job_deletions WHERE job_key=?').get(key);
   if(prior?.status==='deleted')return {key,status:'deleted',deleted:true};
   if(prior)plan=JSON.parse(prior.plan);
   else{
    if(!content_hash||content_hash!==view.content_hash)throw Error('岗位内容已变化，请重新核对后删除');
    db.exec('BEGIN IMMEDIATE');
    const sourceTable=dedupEnabled(db)?'jd_source_jobs':'jobs';
    if(db.prepare(`SELECT content_hash FROM ${sourceTable} WHERE job_key=?`).get(key)?.content_hash!==content_hash)throw Error('岗位内容已变化，请重新核对后删除');
    const memberTable=dedupEnabled(db)?'jd_source_memberships':'memberships';
    const tasks=db.prepare(`SELECT DISTINCT t.* FROM tasks t JOIN ${memberTable} m ON m.task_id=t.task_id WHERE m.job_key=?`).all(key);
    plan={key,platform:view.platform,job_id:view.job_id,tasks};
    db.prepare('INSERT INTO job_deletions VALUES(?,?,?,?,?,?)').run(key,plan.platform,plan.job_id,new Date().toISOString(),'cleanup_pending',JSON.stringify(plan));
    if(dedupEnabled(db))db.prepare('DELETE FROM jd_source_jobs WHERE job_key=?').run(key);
    for(const table of ['labels','memberships','job_versions','jobs'])db.prepare(`DELETE FROM ${table} WHERE job_key=?`).run(key);
    flushJdDedup(db);
    // Retain historical reports; consumers invalidate them by the deletion revision.
    if(exists(db,'snapshots'))for(const s of db.prepare('SELECT snapshot_id,rows_json FROM snapshots').all()){
     const rows=JSON.parse(s.rows_json),kept=rows.filter(r=>r.knowledge_key!==key&&r.key!==key);
     if(rows.length!==kept.length)db.prepare('DELETE FROM snapshots WHERE snapshot_id=?').run(s.snapshot_id);
    }
    db.exec("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'");
    db.exec("INSERT OR REPLACE INTO metadata SELECT 'last_job_deletion_revision',value FROM metadata WHERE key='revision'");
    db.exec('COMMIT');
   }
   try{
    for(const task of plan.tasks){cleanNative(task,plan);cleanSourceFiles(task,plan);}
    const processing=processingDirectory(dataDir),index=config(dataDir,'matching-job-index.json'),semantic=config(dataDir,'job-semantic-index.json');
    cleanDerived(path.join(processing,'role-query.sqlite'),key,'query');
    cleanDerived(path.join(processing,'processing.sqlite'),key,'processing');
    cleanDerived(index?.profileDatabase,key,'profiles');
    if(semantic?.directory)cleanDerived(path.join(semantic.directory,'index.sqlite'),key,'semantic');
    if(index?.directory){const dir=path.join(index.directory,'roles');if(fs.existsSync(dir))for(const file of fs.readdirSync(dir).filter(f=>f.endsWith('.json'))){
     const name=path.join(dir,file),value=JSON.parse(fs.readFileSync(name,'utf8'));
     if(value.rows?.[key]){delete value.rows[key];const tmp=name+'.delete.tmp';fs.writeFileSync(tmp,JSON.stringify(value));fs.renameSync(tmp,name);}
    }}
    cleanRuntimeJson(classifierStorageDirectory(dataDir),plan);
    const matching=process.env.JOB_RESUME_MATCHING_DIR||'E:/Codex/work/job-resume-matching';
    cleanRuntimeJson(matching,plan);
    const scope=createHash('sha256').update(path.resolve(dataDir)+'\n'+filename).digest('hex').slice(0,20);
    const snapshot=path.join('E:/Codex/work/job-assistant-index-cache',scope,'index.snapshot');
    if(fs.existsSync(snapshot))fs.unlinkSync(snapshot);
    const {assistantSessionDirectory}=await import('./job_assistant_storage.mjs');
    const {createAssistantSessionStore}=await import('./job_assistant_sessions.mjs');
    await createAssistantSessionStore(await assistantSessionDirectory(dataDir)).purgeJob(plan);
    db.prepare("UPDATE job_deletions SET status='deleted',plan='{}' WHERE job_key=?").run(key);
    return {key,deleted:true,status:'deleted'};
   }catch(error){return {key,deleted:true,status:'cleanup_pending',error:'已停止使用此岗位，关联数据清理尚未完成：'+error.message};}
  }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}finally{db.close();}
 }
 return {preview,remove};
}
