import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {cleanupEmptyJd,ensureEmptyJdSchema,ensureNativeEmptyJdSchema,suppressDeletedEmptyJob,suppressDeletedEmptyNative} from './empty_jd_cleanup.mjs';
import {enableJdDedup,flushJdDedup,dedupStats} from './jd_dedup.mjs';
const base='E:/Codex/work/20261202-graceful-cleanup-tests';fs.mkdirSync(base,{recursive:true});
const policy={enabled:true,growthRatio:.2,baseline:'after_cleanup'};
test('cleanup with global dedup removes blank aliases and does not resurrect deleted records',()=>{
 const f=fixture();try{
  for(let i=0;i<5;i++)f.add(i,'独立正文'+i);
  cleanupEmptyJd(f.db,{policy});f.add(5,'');enableJdDedup(f.db);
  const r=cleanupEmptyJd(f.db,{policy});assert.equal(r.lastResult.deleted,1);
  assert.equal(dedupStats(f.db).originals,5);assert.equal(dedupStats(f.db).canonical,5);
  assert.equal(f.db.prepare("SELECT count(*) n FROM jd_aliases WHERE source_key='K5'").get().n,0);
  flushJdDedup(f.db);assert.equal(dedupStats(f.db).canonical,5);
  assert.equal(suppressDeletedEmptyJob(f.db,'K5',{job_description:''}),true);
 }finally{f.close();}
});
function fixture(){
 const dir=fs.mkdtempSync(base+'/case-'),db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE jobs(job_key TEXT PRIMARY KEY,platform TEXT,job_id TEXT,content_hash TEXT,raw TEXT,observation TEXT,updated_at TEXT);
 CREATE TABLE memberships(task_id TEXT,job_key TEXT,source TEXT);CREATE TABLE tasks(task_id TEXT,output_dir TEXT);
 CREATE TABLE labels(job_key TEXT);CREATE TABLE job_versions(job_key TEXT);CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);INSERT INTO metadata VALUES('revision','1');`);
 ensureEmptyJdSchema(db);const source=new DatabaseSync(dir+'/统一采集数据.sqlite');
 source.exec(`CREATE TABLE metadata(task_id TEXT);INSERT INTO metadata VALUES('t');CREATE TABLE jobs(platform TEXT,job_id TEXT,data TEXT,PRIMARY KEY(platform,job_id));`);ensureNativeEmptyJdSchema(source);
 db.prepare('INSERT INTO tasks VALUES(?,?)').run('t',dir);
 const add=(id,body)=>{const raw={platform:'实习僧',job_id:String(id),job_name:'测试岗位',job_description:body};db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)').run('K'+id,raw.platform,raw.job_id,'v',JSON.stringify(raw),'{}','now');source.prepare('INSERT INTO jobs VALUES(?,?,?)').run(raw.platform,raw.job_id,JSON.stringify(raw));db.prepare('INSERT INTO memberships VALUES(?,?,?)').run('t','K'+id,dir+'/统一采集数据.sqlite');};
 return {db,source,dir,add,close:()=>{source.close();db.close();}};
}
test('20% growth: idle cleanup deletes only blank JD, resets baseline, blocks reimport, accepts later complete JD',()=>{
 const f=fixture();try{
  for(let i=0;i<100;i++)f.add(i,i<10?' \n ':'有经验者优先');
  assert.equal(cleanupEmptyJd(f.db,{policy}).baseline,100);
  for(let i=100;i<119;i++)f.add(i,'Python开发');
  assert.equal(cleanupEmptyJd(f.db,{policy}).due,false);
  f.add(119,'明确技能');
  assert.equal(cleanupEmptyJd(f.db,{policy,tasks:[{status:'running'}]}).deferred,'waiting_for_idle_and_successful_sync');
  assert.equal(f.db.prepare('SELECT count(*) n FROM jobs').get().n,120);
  assert.equal(cleanupEmptyJd(f.db,{policy,syncErrors:[{error:'disk I/O'}]}).due,true);
  const r=cleanupEmptyJd(f.db,{policy,tasks:[{status:'paused'}]});assert.equal(r.lastResult.deleted,10);assert.equal(r.baseline,110);
  assert.equal(f.source.prepare('SELECT count(*) n FROM jobs').get().n,110);
  assert.equal(f.db.prepare('SELECT count(*) n FROM empty_jd_deleted').get().n,10);
  assert.equal(cleanupEmptyJd(f.db,{policy}).threshold,132);
  const blank={platform:'实习僧',job_id:'0',job_description:''};
  assert.equal(suppressDeletedEmptyNative(f.source,blank),true);assert.equal(suppressDeletedEmptyJob(f.db,'K0',blank),true);
  assert.equal(suppressDeletedEmptyNative(f.source,{...blank,job_description:'补到Python职责'}),false);
  assert.equal(suppressDeletedEmptyJob(f.db,'K0',{...blank,job_description:'补到Python职责'}),false);
  assert.equal(f.db.prepare('SELECT count(*) n FROM jobs WHERE raw LIKE ?').get('%有经验者优先%').n,90);
 }finally{f.close();}
});
test('source with completed JD is not deleted; foreign ownership is blocked without resetting baseline',()=>{
 const f=fixture();try{
  for(let i=0;i<5;i++)f.add(i,i?'有内容':'');cleanupEmptyJd(f.db,{policy});f.add(5,'');
  f.source.prepare('UPDATE jobs SET data=? WHERE job_id=?').run(JSON.stringify({job_description:'最新详情'}),'0');
  f.source.exec("UPDATE metadata SET task_id='foreign'");
  const r=cleanupEmptyJd(f.db,{policy});assert.equal(r.lastResult.deleted,0);assert.equal(r.baseline,5);assert.ok(r.lastResult.blocked.length);
  f.source.exec("UPDATE metadata SET task_id='t'");const r2=cleanupEmptyJd(f.db,{policy});assert.equal(r2.lastResult.deleted,1);assert.ok(f.db.prepare("SELECT 1 FROM jobs WHERE job_key='K0'").get());
 }finally{f.close();}
});
