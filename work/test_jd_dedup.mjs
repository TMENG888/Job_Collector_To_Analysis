import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {enableJdDedup,flushJdDedup,dedupStats,dedupSources,jdGroup} from './jd_dedup.mjs';
import {createKnowledgeStore,knowledgeJobKey} from './job_knowledge_store.mjs';

function fixture(){
 const db=new DatabaseSync(':memory:');db.exec(`
 CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT); INSERT INTO metadata VALUES('revision','1');
 CREATE TABLE jobs(job_key TEXT PRIMARY KEY,platform TEXT,job_id TEXT,content_hash TEXT,raw TEXT,observation TEXT,updated_at TEXT,UNIQUE(platform,job_id));
 CREATE TABLE memberships(task_id TEXT,job_key TEXT,source TEXT,PRIMARY KEY(task_id,job_key));
 CREATE TABLE snapshots(id TEXT,rows_json TEXT);CREATE TABLE labels(id TEXT,job_key TEXT);CREATE TABLE job_versions(job_key TEXT,raw TEXT);
 `);return db;
}
function put(db,key,body,{enabled=false,city='广州',platform='p'}={}){
 const raw=JSON.stringify({platform,job_id:key,job_name:key,job_description:body,city,company_name:key+'公司',job_url:'https://example.com/'+key});
 db.prepare(`INSERT INTO ${enabled?'jd_source_jobs':'jobs'} VALUES(${enabled?'?,?,?,?,?,?,?,?':'?,?,?,?,?,?,?'}) ON CONFLICT(job_key) DO UPDATE SET raw=excluded.raw,content_hash=excluded.content_hash${enabled?',group_key=excluded.group_key':''}`).run(key,platform,key,body+city,raw,'{}','today',...(enabled?[jdGroup(key,raw)]:[]));
 return raw;
}
const member=(db,t,k,enabled=false)=>db.prepare(`INSERT OR REPLACE INTO ${enabled?'jd_source_memberships':'memberships'} VALUES(?,?,?)`).run(t,k,t+'/'+k);
test('exact body only; cross-ID/platform/task merge, blank and whitespace distinctions, full provenance',()=>{
 const db=fixture();put(db,'a','同一正文');put(db,'b','同一正文',{city:'深圳',platform:'other'});put(db,'c','同一正文 ');put(db,'d','');put(db,'e','');put(db,'f',' \n');
 member(db,'t1','a');member(db,'t1','b');member(db,'t2','b');
 const result=enableJdDedup(db);assert.equal(result.originals,6);assert.equal(result.canonical,5);assert.equal(result.original_memberships,3);assert.equal(result.canonical_memberships,2);
 const details=dedupSources(db,'b');assert.equal(details.canonical_key,'a');assert.equal(details.total,2);assert.deepEqual(details.sources.map(x=>x.raw.city),['广州','深圳']);assert.equal(details.sources[1].memberships.length,2);
 assert.deepEqual(enableJdDedup(db),result);db.close();
});
test('incremental duplicate and replay do not resurrect; new task memberships are projected',()=>{
 const db=fixture();put(db,'a','正文');member(db,'t','a');enableJdDedup(db);
 for(let i=0;i<2;i++){db.exec('BEGIN');put(db,'b','正文',{enabled:true});member(db,'new','b',true);flushJdDedup(db);db.exec('COMMIT');}
 assert.equal(dedupStats(db).canonical,1);assert.equal(dedupStats(db).originals,2);assert.equal(dedupStats(db).canonical_memberships,2);db.close();
});
test('representative moves to another group; remaining source promoted; memberships stay attached to source',()=>{
 const db=fixture();put(db,'a','甲');put(db,'b','甲');put(db,'c','乙');member(db,'ta','a');member(db,'tb','b');member(db,'tc','c');enableJdDedup(db);
 db.exec('BEGIN');put(db,'a','乙',{enabled:true});flushJdDedup(db);db.exec('COMMIT');
 assert.equal(dedupSources(db,'b').canonical_key,'b');assert.equal(dedupSources(db,'a').canonical_key,'c');
 assert.deepEqual(db.prepare('SELECT task_id,job_key FROM memberships ORDER BY task_id').all().map(x=>[x.task_id,x.job_key]),[['ta','c'],['tb','b'],['tc','c']]);
 db.exec('BEGIN');put(db,'a','丙',{enabled:true});flushJdDedup(db);db.exec('COMMIT');assert.equal(dedupStats(db).canonical,3);db.close();
});
test('source metadata edit preserves other sources and historical labels/versions/snapshots',()=>{
 const db=fixture(),raw=put(db,'a','正文');put(db,'b','正文');db.prepare('INSERT INTO snapshots VALUES(?,?)').run('s',raw);db.exec("INSERT INTO labels VALUES('label','b');INSERT INTO job_versions VALUES('b','old')");enableJdDedup(db);
 put(db,'b','正文',{enabled:true,city:'上海'});flushJdDedup(db);
 assert.equal(dedupSources(db,'b').sources[1].raw.city,'上海');assert.equal(JSON.parse(db.prepare('SELECT raw FROM jobs').get().raw).city,'广州');
 assert.equal(db.prepare('SELECT rows_json FROM snapshots').get().rows_json,raw);assert.equal(db.prepare('SELECT job_key FROM labels').get().job_key,'b');assert.equal(db.prepare('SELECT raw FROM job_versions').get().raw,'old');db.close();
});
test('rollback retains sources, aliases, primary rows and memberships',()=>{
 const db=fixture();put(db,'a','正文');member(db,'t','a');enableJdDedup(db);const before=dedupStats(db);
 db.exec('BEGIN');put(db,'b','正文',{enabled:true});member(db,'x','b',true);flushJdDedup(db);db.exec('ROLLBACK');assert.deepEqual(dedupStats(db),before);assert.equal(dedupSources(db,'b').total,0);db.close();
});
test('old direct writers cannot insert duplicate rows or bypass canonical source updates',()=>{
 const db=fixture();put(db,'a','正文');enableJdDedup(db);
 assert.throws(()=>put(db,'b','正文'),/jd_source_jobs/);
 assert.throws(()=>db.exec("UPDATE jobs SET raw='{}' WHERE job_key='a'"),/jd_source_jobs/);
 assert.equal(dedupStats(db).canonical,1);db.close();
});
test('blank deletion removes source and alias; a later real JD can return',()=>{
 const db=fixture();put(db,'a','');member(db,'t','a');enableJdDedup(db);db.exec("DELETE FROM jd_source_jobs WHERE job_key='a'");flushJdDedup(db);assert.equal(dedupStats(db).canonical,0);assert.equal(dedupStats(db).original_memberships,0);assert.equal(dedupSources(db,'a').total,0);
 put(db,'a','补齐正文',{enabled:true});member(db,'t','a',true);flushJdDedup(db);assert.equal(dedupStats(db).canonical,1);db.close();
});
test('real store sync, repeated imports, task reads and snapshots respect dedup',async()=>{
 const base='E:/Codex/work/2026-12-04-JD正文合并/tests';await fs.mkdir(base,{recursive:true});const dir=await fs.mkdtemp(base+'/store-');
 const tasks=[];for(const t of ['one','two']){const outputDir=path.join(dir,t);await fs.mkdir(outputDir);await fs.writeFile(path.join(outputDir,'任务归属.json'),JSON.stringify({task_id:t}));tasks.push({id:t,label:t,outputDir});const db=new DatabaseSync(path.join(outputDir,'统一采集数据.sqlite'));db.exec('CREATE TABLE metadata(task_id TEXT);CREATE TABLE jobs(platform TEXT,job_id TEXT,data TEXT,PRIMARY KEY(platform,job_id))');db.prepare('INSERT INTO metadata VALUES(?)').run(t);db.prepare('INSERT INTO jobs VALUES(?,?,?)').run('测试平台',t,JSON.stringify({platform:'测试平台',job_id:t,job_name:'工程师',job_description:'负责平台开发、维护部署和接口集成，使用Python开发应用。',city:t==='one'?'广州':'深圳'}));db.close();}
 await fs.writeFile(path.join(dir,'tasks.json'),JSON.stringify(tasks));const store=createKnowledgeStore(dir);await store.sync({refresh:false});const snapshot=await store.snapshot('kb://all');
 const db=new DatabaseSync(store.filename);enableJdDedup(db);db.exec('DELETE FROM sources');db.close();const replay=await store.sync({refresh:false});assert.deepEqual(replay.sync_errors,[]);assert.equal(replay.rows,1);assert.equal((await store.read(snapshot.uri)).rows.length,2);assert.equal((await store.read('kb://task/two')).rows.length,1);
 assert.equal((await store.dedup(knowledgeJobKey({platform:'测试平台',job_id:'two'}))).total,2);
 assert.equal((await store.sync({refresh:false})).revision,replay.revision);
});
