import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createJobDeletionService,ensureJobDeletionSchema,scrubDeletedPosting} from './job_deletion.mjs';
import {enableJdDedup} from './jd_dedup.mjs';
import {openQueryDatabase} from './insight-query-store.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {randomUUID} from 'node:crypto';
import http from 'node:http';
import {createKnowledgeHandler} from './job_knowledge_http.mjs';
import {ensureProcessingSchema} from './processing_cache_schema.mjs';
const base='E:/Codex/work/2026-12-06-job-deletion-tests';fs.mkdirSync(base,{recursive:true});
const key='K'+ 'a'.repeat(24),other='K'+'b'.repeat(24);
function fixture(){
 const dir=fs.mkdtempSync(path.join(base,'case-')),task=path.join(dir,'task'),cache=path.join(dir,'cache');
 fs.mkdirSync(task);fs.mkdirSync(cache);fs.mkdirSync(path.join(dir,'knowledge'));
 fs.writeFileSync(path.join(dir,'processing-storage.json'),JSON.stringify({directory:cache}));
 fs.writeFileSync(path.join(task,'任务归属.json'),JSON.stringify({task_id:'t'}));
 const db=new DatabaseSync(path.join(dir,'knowledge','岗位知识库.sqlite'));
 db.exec(`CREATE TABLE jobs(job_key TEXT PRIMARY KEY,platform TEXT,job_id TEXT,content_hash TEXT,raw TEXT,observation TEXT,updated_at TEXT);
 CREATE TABLE memberships(task_id TEXT,job_key TEXT,source TEXT,PRIMARY KEY(task_id,job_key));CREATE TABLE tasks(task_id TEXT PRIMARY KEY,output_dir TEXT,archived INTEGER);
 CREATE TABLE labels(job_key TEXT);CREATE TABLE job_versions(job_key TEXT);CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);INSERT INTO metadata VALUES('revision','1');
 CREATE TABLE analyses(role TEXT,data TEXT);CREATE TABLE snapshots(snapshot_id TEXT,rows_json TEXT);`);
 const row={platform:'实习僧',job_id:'same-id',job_name:'待删除岗位',job_description:'Python\n岗位原文',company_name:'测试公司'};
 for(const [k,platform] of [[key,'实习僧'],[other,'前程无忧']]){db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)').run(k,platform,row.job_id,'v',JSON.stringify({...row,platform}),'{}','now');db.prepare('INSERT INTO memberships VALUES(?,?,?)').run('t',k,'native');}
 db.prepare('INSERT INTO tasks VALUES(?,?,?)').run('t',task,0);enableJdDedup(db);ensureJobDeletionSchema(db);
 const native=new DatabaseSync(path.join(task,'统一采集数据.sqlite'));
 native.exec('CREATE TABLE metadata(task_id TEXT);INSERT INTO metadata VALUES(\'t\');CREATE TABLE jobs(platform TEXT,job_id TEXT,data TEXT,PRIMARY KEY(platform,job_id))');
 for(const platform of ['实习僧','前程无忧'])native.prepare('INSERT INTO jobs VALUES(?,?,?)').run(platform,row.job_id,JSON.stringify({...row,platform}));
 fs.writeFileSync(path.join(task,'shixiseng_标准化数据.csv'),'platform,job_id,job_name,job_description\n实习僧,same-id,待删除岗位,"Python\n岗位原文"\n实习僧,keep,保留岗位,SQL\n');
 const query=openQueryDatabase(path.join(cache,'role-query.sqlite'));
 query.prepare('INSERT INTO generations VALUES(?,?,?,?,?,?,?,?,?)').run('g','测试','v','r','1','now',2,2,0);query.exec("INSERT INTO publications VALUES('测试','g')");
 for(const k of [key,other]){query.prepare('INSERT INTO facts VALUES(?,?,?,?)').run(k,'v','r','{}');query.prepare('INSERT INTO members VALUES(?,?,?,?)').run('g',k,'v','include');}
 // Keep every generated/test cache away from production runtime directories.
 process.env.JOB_RESUME_MATCHING_DIR=path.join(dir,'matching');process.env.JOB_ASSISTANT_SESSIONS_DIR=path.join(dir,'sessions');
 return {dir,task,db,native,query,row,service:createJobDeletionService(dir),close(){db.close();native.close();query.close();}};
}
test('confirmed posting deletion cascades, preserves other platform/same-JD record, blocks reimport and is idempotent',async()=>{
 const f=fixture();try{
  const cachePath=path.join(f.dir,'cache','processing.sqlite'),cache=new DatabaseSync(cachePath);ensureProcessingSchema(cache);
  for(const k of [key,other]){cache.prepare('INSERT INTO processed_versions VALUES(?,?,?,?)').run(k,'v','rules','{}');cache.prepare('INSERT INTO run_members VALUES(?,?,?,?,?)').run('batch',k,'v','rules',1);}cache.close();
  await assert.rejects(f.service.remove({key,content_hash:'v'}),/确认/);
  await assert.rejects(f.service.remove({key,content_hash:'stale',confirmed:true}),/变化/);
  assert.equal(f.service.preview(key).title,'待删除岗位');
  const result=await f.service.remove({key,content_hash:'v',confirmed:true});assert.equal(result.status,'deleted',JSON.stringify(result));
  const checked=new DatabaseSync(cachePath);
  try{for(const table of ['processed_versions','run_members']){assert(!checked.prepare(`SELECT 1 FROM ${table} WHERE job_key=?`).get(key));assert(checked.prepare(`SELECT 1 FROM ${table} WHERE job_key=?`).get(other));}
    checked.prepare('INSERT INTO processed_versions VALUES(?,?,?,?)').run(key,'v','rules','{}');assert(!checked.prepare('SELECT 1 FROM processed_versions WHERE job_key=?').get(key));
  }finally{checked.close();}
  assert(!f.db.prepare('SELECT 1 FROM jd_source_jobs WHERE job_key=?').get(key));assert(f.db.prepare('SELECT 1 FROM jobs WHERE job_key=?').get(other));
  assert(!f.native.prepare('SELECT 1 FROM jobs WHERE platform=? AND job_id=?').get('实习僧','same-id'));assert(f.native.prepare('SELECT 1 FROM jobs WHERE platform=?').get('前程无忧'));
  assert(!f.query.prepare('SELECT 1 FROM members WHERE job_key=?').get(key));
  const g=f.query.prepare('SELECT g.* FROM generations g JOIN publications p ON g.id=p.generation').get();assert.equal(g.included,1);assert.notEqual(g.id,'g');
  assert(!fs.readFileSync(path.join(f.task,'shixiseng_标准化数据.csv'),'utf8').includes('same-id'));
  f.native.prepare('INSERT INTO jobs VALUES(?,?,?)').run('实习僧','same-id',JSON.stringify(f.row));assert.equal(f.native.prepare('SELECT count(*) n FROM jobs').get().n,1);
  f.query.prepare('INSERT INTO members VALUES(?,?,?,?)').run('old-worker',key,'v','include');assert(!f.query.prepare('SELECT 1 FROM members WHERE job_key=?').get(key));
  f.db.prepare('INSERT INTO jd_source_jobs VALUES(?,?,?,?,?,?,?,?)').run(key,'实习僧','same-id','v',JSON.stringify(f.row),'{}','now','group');assert(!f.db.prepare('SELECT 1 FROM jd_source_jobs WHERE job_key=?').get(key));
  assert.equal((await f.service.remove({key,confirmed:true})).status,'deleted');
 }finally{f.close();}
});
test('partial cleanup is explicit and retry resumes after source ownership is repaired',async()=>{
 const f=fixture();try{
  f.native.exec("UPDATE metadata SET task_id='wrong'");
  const result=await f.service.remove({key,content_hash:'v',confirmed:true});assert.equal(result.status,'cleanup_pending');assert.match(result.error,/归属/);
  assert(!f.db.prepare('SELECT 1 FROM jobs WHERE job_key=?').get(key));
  f.native.exec("UPDATE metadata SET task_id='t'");assert.equal((await f.service.remove({key,confirmed:true})).status,'deleted');
 }finally{f.close();}
});
test('structured purge only removes identified records and handles per-job maps',()=>{
 const plan={key,platform:'实习僧',job_id:'1'};
 assert.deepEqual(scrubDeletedPosting({jobs:[{key},{key:other},{platform:'前程无忧',job_id:'1'}],profiles:{[key]:{text:'JD'},[other]:{text:'keep'}}},plan),{jobs:[{key:other},{platform:'前程无忧',job_id:'1'}],profiles:{[other]:{text:'keep'}}});
});
test('encrypted history removes posting evidence and stale writes cannot resurrect it',async()=>{
 const f=fixture();try{
  const directory=path.join(f.dir,'sessions'),protect=async(_mode,text)=>text;
  const rawStore=createAssistantSessionStore(directory,{protect});
  const record={id:randomUUID(),turns:[{id:'turn-1',message:'推荐',turn:{turnId:'turn-1',result:{sources:[{key,description:'private JD'},{key:other,description:'keep'}]}}}],state:{},created:1,updated:1};
  await rawStore.write(record);
  await rawStore.purgeJob({key,platform:'实习僧',job_id:'same-id'});
  assert.equal((await rawStore.read(record.id)).turns[0].turn.result.sources.length,1);
  f.db.prepare('INSERT INTO job_deletions VALUES(?,?,?,?,?,?)').run(key,'实习僧','same-id','now','deleted','{}');
  const guarded=createAssistantSessionStore(directory,{protect,database:path.join(f.dir,'knowledge','岗位知识库.sqlite')});
  await guarded.write(record);
  assert.equal((await rawStore.read(record.id)).turns[0].turn.result.sources.length,1);
 }finally{f.close();}
});
test('HTTP rejects cross-site/unconfirmed/stale deletion and returns idempotent receipt',async()=>{
 const f=fixture(),handler=createKnowledgeHandler(f.dir);
 const server=http.createServer((req,res)=>{void handler(req,res,new URL(req.url,'http://localhost').pathname);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${server.address().port}/api/knowledge/jobs/delete`;
 const post=(body,headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 try{
  const preview=await(await fetch(url+'?key='+key)).json();assert.equal(preview.content_hash,'v');
  assert.equal((await post({key,confirmed:true,content_hash:'v'},{'sec-fetch-site':'cross-site'})).status,400);
  assert.equal((await post({key,content_hash:'v'})).status,400);
  assert.equal((await post({key,confirmed:true,content_hash:'stale'})).status,400);
  assert.equal((await(await post({key,confirmed:true,content_hash:'v'})).json()).status,'deleted');
  assert.equal((await(await post({key,confirmed:true})).json()).status,'deleted');
 }finally{await new Promise(resolve=>server.close(resolve));f.close();}
});
