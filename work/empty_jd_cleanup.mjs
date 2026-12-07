import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {dedupEnabled,flushJdDedup} from './jd_dedup.mjs';

// Empty extraction is never a deletion criterion. Treat malformed data as an error.
export const hasJdBody=row=>Boolean(String(row.job_description||row['岗位描述']||'').trim());
export function ensureNativeEmptyJdSchema(db){db.exec('CREATE TABLE IF NOT EXISTS empty_jd_deleted(platform TEXT,job_id TEXT,raw TEXT NOT NULL,deleted_at TEXT NOT NULL,PRIMARY KEY(platform,job_id))');}
export function suppressDeletedEmptyNative(db,row){
 const key=[String(row.platform),String(row.job_id)];
 if(!db.prepare('SELECT 1 FROM empty_jd_deleted WHERE platform=? AND job_id=?').get(...key))return false;
 if(!hasJdBody(row))return true;
 db.prepare('DELETE FROM empty_jd_deleted WHERE platform=? AND job_id=?').run(...key);return false;
}
export function ensureEmptyJdSchema(db){db.exec(`
 CREATE TABLE IF NOT EXISTS empty_jd_cleanup_state(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS empty_jd_deleted(job_key TEXT PRIMARY KEY,raw TEXT NOT NULL,deleted_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS empty_jd_cleanup_archive(job_key TEXT,deleted_at TEXT,raw TEXT NOT NULL,PRIMARY KEY(job_key,deleted_at));
 CREATE TABLE IF NOT EXISTS empty_jd_cleanup_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,data TEXT NOT NULL);
 `);}
export function suppressDeletedEmptyJob(db,key,row){
 if(!db.prepare('SELECT 1 FROM empty_jd_deleted WHERE job_key=?').get(key))return false;
 if(!hasJdBody(row))return true;
 db.prepare('DELETE FROM empty_jd_deleted WHERE job_key=?').run(key);return false;
}
export function readEmptyJdPolicy(dataDir){
 try{return JSON.parse(fs.readFileSync(path.join(dataDir,'empty-jd-cleanup.json'),'utf8'));}
 catch(e){if(e.code==='ENOENT')return {enabled:false};throw e;}
}
export function cleanupEmptyJd(db,{policy,tasks=[],now=()=>new Date().toISOString(),syncErrors=[]}={}){
 if(!policy?.enabled)return {enabled:false};
 if(policy.growthRatio!==0.2||policy.baseline!=='after_cleanup')throw Error('空正文清理策略须为上次清理后全库数量增长20%');
 ensureEmptyJdSchema(db);
 const count=()=>db.prepare('SELECT count(*) n FROM jobs').get().n;
 const put=s=>db.prepare('INSERT INTO empty_jd_cleanup_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(JSON.stringify(s));
 let state=JSON.parse(db.prepare('SELECT data FROM empty_jd_cleanup_state WHERE id=1').get()?.data||'null');
 if(!state){state={baseline:count(),enabledAt:now(),lastCleanupAt:null};put(state);return {enabled:true,...state,initialized:true};}
 const total=count(),threshold=Math.ceil(state.baseline*6/5);
 if(total<threshold||total===0)return {enabled:true,...state,current:total,threshold,due:false};
 // Wait for every in-flight writer to finish. A paused collector's checkpoints
 // remain intact; later successful details may re-admit the same job ID.
 if(syncErrors.length||tasks.some(t=>['running','stopping','starting'].includes(t.status)))return {enabled:true,...state,current:total,threshold,due:true,deferred:'waiting_for_idle_and_successful_sync'};
 const stamp=now();
 const native=new Map(),transactions=new Set(),plans=[],blocked=[];
 try{
  db.exec('BEGIN IMMEDIATE');
  const jobs=db.prepare('SELECT * FROM jobs').all().filter(j=>!hasJdBody(JSON.parse(j.raw)));
  for(const j of jobs){
   const memberships=db.prepare('SELECT * FROM memberships WHERE job_key=?').all(j.job_key),sources=[];
   let eligible=true;
   for(const m of memberships){
    const task=db.prepare('SELECT * FROM tasks WHERE task_id=?').get(m.task_id);
    if(!task){eligible=false;break;}
    const file=path.join(task.output_dir,'统一采集数据.sqlite');
    try{
     if(!fs.existsSync(file))throw Error('原始任务库缺失');
     if(!native.has(file)){
      const source=new DatabaseSync(file);
      try{source.exec('PRAGMA busy_timeout=5000');
       if(source.prepare('SELECT task_id FROM metadata').get()?.task_id!==m.task_id)throw Error('任务库归属不一致');
       ensureNativeEmptyJdSchema(source);source.exec('BEGIN IMMEDIATE');transactions.add(source);native.set(file,source);
      }catch(e){source.close();throw e;}
     }
     const source=native.get(file),raw=source.prepare('SELECT data FROM jobs WHERE platform=? AND job_id=?').get(j.platform,j.job_id);
     if(raw&&hasJdBody(JSON.parse(raw.data))){eligible=false;break;}
     sources.push({file,platform:j.platform,job_id:j.job_id,raw:raw?.data});
    }catch(error){eligible=false;blocked.push({key:j.job_key,error:error.message});break;}
   }
   if(eligible)plans.push({job:j,memberships,sources,versions:db.prepare('SELECT * FROM job_versions WHERE job_key=?').all(j.job_key),labels:db.prepare('SELECT * FROM labels WHERE job_key=?').all(j.job_key)});
  }
  // Each native deletion is transactional and archived before removal. If a
  // later commit fails, the next pass replays idempotently; baseline is unchanged.
  for(const p of plans)for(const s of p.sources){const source=native.get(s.file);
   if(s.raw)source.prepare('INSERT OR REPLACE INTO empty_jd_deleted VALUES(?,?,?,?)').run(s.platform,s.job_id,s.raw,stamp);
   source.prepare('DELETE FROM jobs WHERE platform=? AND job_id=?').run(s.platform,s.job_id);
  }
  for(const source of transactions){source.exec('COMMIT');transactions.delete(source);}
  try{
   for(const p of plans){const key=p.job.job_key;
    db.prepare('INSERT OR REPLACE INTO empty_jd_deleted VALUES(?,?,?)').run(key,JSON.stringify(p),stamp);
    db.prepare('INSERT OR IGNORE INTO empty_jd_cleanup_archive VALUES(?,?,?)').run(key,stamp,JSON.stringify(p));
    if(dedupEnabled(db))db.prepare('DELETE FROM jd_source_jobs WHERE job_key=?').run(key);
    for(const table of ['labels','memberships','job_versions','jobs'])db.prepare(`DELETE FROM ${table} WHERE job_key=?`).run(key);
   }
   flushJdDedup(db);
   if(plans.length)db.exec("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'");
   const result={at:stamp,before:total,deleted:plans.length,after:count(),blocked};
   db.prepare('INSERT INTO empty_jd_cleanup_runs(data) VALUES(?)').run(JSON.stringify(result));
   state={...state,baseline:blocked.length?state.baseline:result.after,lastCleanupAt:blocked.length?state.lastCleanupAt:stamp,lastResult:result};put(state);
   db.exec('COMMIT');return {enabled:true,...state,due:false};
  }catch(e){db.exec('ROLLBACK');throw e;}
 }finally{try{db.exec('ROLLBACK');}catch{}for(const source of native.values()){try{if(transactions.has(source))source.exec('ROLLBACK');}finally{source.close();}}}
}
