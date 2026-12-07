import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {matchHash} from './resume_matching_contract.mjs';
import {validateUieProfile} from './matching_uie.mjs';

export const jobUieStoreVersion='job-uie-store-v1';
export function openJobUieStore(filename,identity,{qualificationIdentity=null}={}){
 fs.mkdirSync(path.dirname(filename),{recursive:true});
 const db=new DatabaseSync(filename);db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS documents(source_hash TEXT PRIMARY KEY,text TEXT NOT NULL,status TEXT NOT NULL,profile TEXT,error TEXT,attempts INTEGER NOT NULL DEFAULT 0,retry_after INTEGER NOT NULL DEFAULT 0,updated_at TEXT,priority INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS documents_queue ON documents(status,retry_after);
 CREATE TABLE IF NOT EXISTS jobs(job_key TEXT PRIMARY KEY,content_hash TEXT NOT NULL,source_hash TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS jobs_document ON jobs(source_hash);`);
 db.exec(`CREATE TABLE IF NOT EXISTS qualifications(source_hash TEXT NOT NULL,model_identity TEXT NOT NULL,status TEXT NOT NULL,profile TEXT,error TEXT,attempts INTEGER NOT NULL DEFAULT 0,retry_after INTEGER NOT NULL DEFAULT 0,updated_at TEXT,PRIMARY KEY(source_hash,model_identity));
 CREATE INDEX IF NOT EXISTS qualifications_queue ON qualifications(model_identity,status,retry_after);`);
 const get=k=>db.prepare('SELECT value FROM metadata WHERE key=?').get(k)?.value;
 const set=(k,v)=>db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,String(v));
 const prior=get('uie_identity');if(prior&&prior!==identity){db.close();throw Error('UIE版本不同，必须使用独立提取库');}set('uie_identity',identity);set('version',jobUieStoreVersion);
 if(qualificationIdentity){
  set('qualification_identity',qualificationIdentity);
  db.prepare("INSERT OR IGNORE INTO qualifications(source_hash,model_identity,status,error,attempts,updated_at) SELECT source_hash,?,CASE WHEN trim(text)='' AND status='failed' THEN 'failed' WHEN trim(text)='' THEN 'empty' ELSE 'pending' END,CASE WHEN trim(text)='' THEN error ELSE NULL END,CASE WHEN trim(text)='' AND status='failed' THEN 3 ELSE 0 END,? FROM documents").run(qualificationIdentity,new Date().toISOString());
 }
 function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
 // Call only after acquiring the single-writer process lock.
 function recover(){db.prepare("UPDATE documents SET status='pending' WHERE status='processing'").run();if(qualificationIdentity)db.prepare("UPDATE qualifications SET status='pending' WHERE status='processing' AND model_identity=?").run(qualificationIdentity);}
 function ingest(row,raw,priority=0){
  if(db.prepare('SELECT content_hash FROM jobs WHERE job_key=?').get(row.job_key)?.content_hash===row.content_hash)return 0;
  let body,parseError;try{const job=JSON.parse(raw);body=String(job.job_description||job['岗位描述']||'');}catch(e){body='';parseError='岗位源记录JSON无法解析';}
  const hash=parseError?matchHash('invalid:'+row.job_key+':'+row.content_hash):matchHash(body);
  db.prepare('INSERT OR IGNORE INTO documents(source_hash,text,status,error,updated_at,priority,attempts) VALUES(?,?,?,?,?,?,?)').run(hash,body,parseError?'failed':body.trim()?'pending':'empty',parseError||(!body.trim()?'岗位正文为空':null),new Date().toISOString(),priority,parseError?3:0);
  if(qualificationIdentity)db.prepare('INSERT OR IGNORE INTO qualifications(source_hash,model_identity,status,error,attempts,updated_at) VALUES(?,?,?,?,?,?)').run(hash,qualificationIdentity,parseError?'failed':body.trim()?'pending':'empty',parseError||(!body.trim()?'岗位正文为空':null),parseError?3:0,new Date().toISOString());
  if(priority)db.prepare('UPDATE documents SET priority=max(priority,?) WHERE source_hash=?').run(priority,hash);
  db.prepare('INSERT INTO jobs VALUES(?,?,?) ON CONFLICT(job_key) DO UPDATE SET content_hash=excluded.content_hash,source_hash=excluded.source_hash').run(row.job_key,row.content_hash,hash);return 1;
 }
 function enqueue(sourceFile,keys){const source=new DatabaseSync(sourceFile,{readOnly:true});source.exec('PRAGMA busy_timeout=5000');try{return transaction(()=>{let n=0;const read=source.prepare('SELECT job_key,content_hash,raw FROM jobs WHERE job_key=?');for(const key of keys){const row=read.get(key);if(row)n+=ingest(row,row.raw,2);}return n;});}finally{source.close();}}
 function scan(sourceFile,limit=1000){
  const source=new DatabaseSync(sourceFile,{readOnly:true});source.exec('PRAGMA busy_timeout=5000');
  try{
   const cursor=get('cursor')||'';
   const rows=source.prepare('SELECT job_key,content_hash FROM jobs WHERE job_key>? ORDER BY job_key LIMIT ?').all(cursor,limit);
   const raw=source.prepare('SELECT raw FROM jobs WHERE job_key=? AND content_hash=?');
   let changed=0;
   transaction(()=>{
    if(source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='empty_jd_deleted'").get()){
     for(const row of source.prepare('SELECT job_key FROM empty_jd_deleted WHERE job_key NOT IN (SELECT job_key FROM jobs)').all())db.prepare('DELETE FROM jobs WHERE job_key=?').run(row.job_key);
    }
    if(!cursor)set('source_total',source.prepare('SELECT count(*) n FROM jobs').get().n);
    for(const row of rows){
     if(db.prepare('SELECT content_hash FROM jobs WHERE job_key=?').get(row.job_key)?.content_hash===row.content_hash)continue;
     const value=raw.get(row.job_key,row.content_hash);if(!value)continue; // Changed mid-scan: pick up on next sweep.
     changed+=ingest(row,value.raw,Number(get('scan_count')||0)>0?1:0);
    }
    set('cursor',rows.at(-1)?.job_key||'');
    if(!rows.length){set('last_scan_at',new Date().toISOString());set('scan_count',Number(get('scan_count')||0)+1);set('source_total',source.prepare('SELECT count(*) n FROM jobs').get().n);}
   });
   return {scanned:rows.length,changed,complete:!rows.length};
  }finally{source.close();}
 }
 function claim(limit=32){return transaction(()=>{
  const rows=db.prepare("SELECT source_hash AS key,text FROM documents WHERE status='pending' OR (status='failed' AND attempts<3 AND retry_after<=?) ORDER BY priority DESC,rowid LIMIT ?").all(Date.now(),limit);
  const update=db.prepare("UPDATE documents SET status='processing',attempts=attempts+1 WHERE source_hash=?");for(const r of rows)update.run(r.key);return rows.map(r=>({...r,kind:'jd'}));
 });}
 function save(row){
  const doc=db.prepare('SELECT text FROM documents WHERE source_hash=?').get(row.key);if(!doc)throw Error('未知提取正文');
  try{
   if(row.error)throw Error(row.error);
   const p=validateUieProfile(row.profile,doc.text),status=p.skills.length||p.tasks.length?'ready':'empty';
   db.prepare('UPDATE documents SET status=?,profile=?,error=NULL,retry_after=0,updated_at=? WHERE source_hash=?').run(status,JSON.stringify(p),new Date().toISOString(),row.key);
  }catch(e){db.prepare("UPDATE documents SET status='failed',error=?,retry_after=?,updated_at=? WHERE source_hash=?").run(String(e.message).slice(0,500),Date.now()+300000,new Date().toISOString(),row.key);}
 }
 function claimQualifications(limit=32,preferred=[]){
  if(!qualificationIdentity)return [];
  return transaction(()=>{
   const select="SELECT q.source_hash AS key,d.text FROM qualifications q JOIN documents d USING(source_hash) WHERE q.model_identity=? AND (q.status='pending' OR (q.status='failed' AND q.attempts<3 AND q.retry_after<=?))";
   const first=preferred.length?db.prepare(select+` AND q.source_hash IN (${preferred.map(()=>'?').join(',')}) LIMIT ?`).all(qualificationIdentity,Date.now(),...preferred,limit):[];
   const keys=new Set(first.map(r=>r.key));
   const rows=[...first,...db.prepare(select+' ORDER BY d.priority DESC,q.rowid LIMIT ?').all(qualificationIdentity,Date.now(),limit).filter(r=>!keys.has(r.key))].slice(0,limit);
   const update=db.prepare("UPDATE qualifications SET status='processing',attempts=attempts+1 WHERE source_hash=? AND model_identity=?");
   for(const r of rows)update.run(r.key,qualificationIdentity);
   return rows.map(r=>({...r,kind:'jd'}));
  });
 }
 function saveQualifications(row){
  if(!qualificationIdentity)throw Error('资格模型未配置');
  const doc=db.prepare('SELECT text FROM documents WHERE source_hash=?').get(row.key);if(!doc)throw Error('未知提取正文');
  try{
   if(row.error)throw Error(row.error);
   const p=validateUieProfile(row.profile,doc.text,{fields:['qualifications']});
   db.prepare('UPDATE qualifications SET status=?,profile=?,error=NULL,retry_after=0,updated_at=? WHERE source_hash=? AND model_identity=?').run(p.qualifications.length?'ready':'empty',JSON.stringify(p),new Date().toISOString(),row.key,qualificationIdentity);
  }catch(e){db.prepare("UPDATE qualifications SET status='failed',error=?,retry_after=?,updated_at=? WHERE source_hash=? AND model_identity=?").run(String(e.message).slice(0,500),Date.now()+300000,new Date().toISOString(),row.key,qualificationIdentity);}
 }
 function status(){
  const counts=Object.fromEntries(db.prepare('SELECT d.status,count(*) n FROM jobs j JOIN documents d USING(source_hash) GROUP BY d.status').all().map(r=>[r.status,r.n]));
  const docs=Object.fromEntries(db.prepare('SELECT status,count(*) n FROM documents GROUP BY status').all().map(r=>[r.status,r.n]));
  const qualification=qualificationIdentity?{identity:qualificationIdentity,jobs:Object.fromEntries(db.prepare('SELECT q.status,count(*) n FROM jobs j JOIN qualifications q USING(source_hash) WHERE q.model_identity=? GROUP BY q.status').all(qualificationIdentity).map(r=>[r.status,r.n])),unique_documents:Object.fromEntries(db.prepare('SELECT status,count(*) n FROM qualifications WHERE model_identity=? GROUP BY status').all(qualificationIdentity).map(r=>[r.status,r.n])),all_fields_completed:db.prepare("SELECT count(*) n FROM jobs j JOIN documents d USING(source_hash) JOIN qualifications q USING(source_hash) WHERE q.model_identity=? AND d.status IN ('ready','empty') AND q.status IN ('ready','empty')").get(qualificationIdentity).n,errors:db.prepare("SELECT source_hash,error,attempts FROM qualifications WHERE model_identity=? AND status='failed' LIMIT 10").all(qualificationIdentity)}:null;
  return {version:jobUieStoreVersion,uie_identity:identity,total:db.prepare('SELECT count(*) n FROM jobs').get().n,source_total:Number(get('source_total')||0),jobs:counts,unique_documents:docs,qualification,scan_cursor:get('cursor')||'',scan_count:Number(get('scan_count')||0),last_scan_at:get('last_scan_at')||null,errors:db.prepare("SELECT source_hash,error,attempts FROM documents WHERE status='failed' LIMIT 10").all()};
 }
 return {db,scan,enqueue,claim,save,claimQualifications,saveQualifications,recover,status,close:()=>db.close()};
}

export function readJobUieProfiles({database,identity,jobs}){
 const counts={total:jobs.length,indexed:0,empty:0,failed:0,stale:0,missing:0},profiles={};
 if(!fs.existsSync(database))return {profiles,counts:{...counts,missing:jobs.length},version:jobUieStoreVersion,uie_identity:identity};
 const db=new DatabaseSync(database,{readOnly:true});db.exec('PRAGMA busy_timeout=5000');
 try{
  if(db.prepare("SELECT value FROM metadata WHERE key='uie_identity'").get()?.value!==identity)throw Error('后台岗位提取库模型版本不符');
  const qualificationIdentity=db.prepare("SELECT value FROM metadata WHERE key='qualification_identity'").get()?.value;
  const qualificationRead=qualificationIdentity?db.prepare('SELECT status,profile,updated_at,error FROM qualifications WHERE source_hash=? AND model_identity=?'):null;
  const qualification_profiles={},field_states={};
  const read=db.prepare('SELECT j.content_hash,j.source_hash,d.status,d.profile,d.updated_at FROM jobs j JOIN documents d USING(source_hash) WHERE j.job_key=?');let updated=null;
  for(const job of jobs){
   const r=read.get(job.key);if(!r){counts.missing++;continue;}
   if(r.source_hash!==matchHash(job.description||'')||job.content_hash&&r.content_hash!==job.content_hash){counts.stale++;continue;}
   const q=qualificationRead?.get(r.source_hash,qualificationIdentity);
   field_states[job.key]={skills:r.status,tasks:r.status,qualifications:q?.status||'missing'};
   if(q&&['ready','empty'].includes(q.status))qualification_profiles[job.key]={...(q.profile?validateUieProfile(JSON.parse(q.profile),job.description,{fields:['qualifications']}):{qualifications:[]}),identity:qualificationIdentity,updated_at:q.updated_at};
   if(r.status==='empty'){counts.empty++;continue;}if(r.status==='failed'){counts.failed++;continue;}
   if(r.status!=='ready'){counts.missing++;continue;}
   const valid=validateUieProfile(JSON.parse(r.profile),job.description);
   profiles[job.key]={...valid,...(qualification_profiles[job.key]?{qualifications:qualification_profiles[job.key].qualifications}:{}),qualification_status:q?.status||'missing',qualification_identity:qualificationIdentity||null,source:'uie-all-jobs-background',skills:valid.skills.map(s=>({...s,quote:s.text,name:s.text})),tasks:valid.tasks.map(s=>({...s,quote:s.text,name:s.text}))};counts.indexed++;if(!updated||r.updated_at>updated)updated=r.updated_at;
  }
  return {profiles,counts,qualification_profiles,field_states,qualification_identity:qualificationIdentity||null,version:jobUieStoreVersion,uie_identity:identity,created_at:updated};
 }finally{db.close();}
}

export function createStoredJobUieExtractor({database,identity}){
 return {
  async signature(){const r=readJobUieProfiles({database,identity,jobs:[]});return identity+':stored-drafts-v1:'+String(r.qualification_identity||'none');},
  async extract(docs,{signal,onProgress=async()=>{}}={}){
   signal?.throwIfAborted();if(docs.some(d=>d.kind!=='jd'))throw Error('后台岗位画像仅支持JD');
   const r=readJobUieProfiles({database,identity,jobs:docs.map(d=>({key:d.key,description:d.text}))});
   for(const [key,q] of Object.entries(r.qualification_profiles||{}))if(!r.profiles[key])r.profiles[key]={skills:[],tasks:[],qualifications:q.qualifications};
   await onProgress({stage:'uie',done:docs.length,total:docs.length,reused:Object.keys(r.profiles).length,message:'正在复用后台岗位字段，未完成字段由原文核验补充'});
   return {...r,reused:Object.keys(r.profiles).length,extracted:0};
  }
 };
}
