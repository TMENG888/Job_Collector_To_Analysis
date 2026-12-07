import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openJobUieStore,readJobUieProfiles,jobUieStoreVersion,createStoredJobUieExtractor} from './job_uie_store.mjs';
import {loadFullJobProfiles,fullJobIndexVersion} from './matching_job_index.mjs';
import {createUieExtractor} from './matching_uie.mjs';

const root='E:/Codex/temp/20261202-uie-production-tests';await fs.mkdir(root,{recursive:true});
async function fixture(){const dir=await fs.mkdtemp(root+'/run-'),source=path.join(dir,'source.sqlite'),database=path.join(dir,'profiles.sqlite');const db=new DatabaseSync(source);db.exec('CREATE TABLE jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT)');return {dir,source,database,db,put:(key,hash,body)=>db.prepare('INSERT OR REPLACE INTO jobs VALUES(?,?,?)').run(key,hash,JSON.stringify({job_description:body}))};}
const profile=text=>({skills:[{text,start:0,end:text.length,score:.9}],tasks:[]});
const qualification=text=>({qualifications:[{text,start:0,end:text.length,score:.9}]});
test('qualification backfill preserves completed base bytes, deduplicates and gives untouched jobs all fields',async()=>{
 const f=await fixture();f.put('a','1','本科在读');f.put('dup','1','本科在读');f.put('empty-spans','1','没有经验要求');f.put('new','1','三年经验');
 let store=openJobUieStore(f.database,'base');sweep(store,f.source);
 for(const d of store.claim())if(d.text==='本科在读')store.save({key:d.key,profile:profile(d.text)});else if(d.text==='没有经验要求')store.save({key:d.key,profile:{skills:[],tasks:[]}});
 const snapshot=store.db.prepare("SELECT * FROM documents WHERE status IN ('ready','empty') ORDER BY source_hash").all();store.close();
 store=openJobUieStore(f.database,'base',{qualificationIdentity:'q1'});store.recover();
 const base=store.claim();assert.equal(base.length,1);assert.equal(base[0].text,'三年经验');store.save({key:base[0].key,profile:profile(base[0].text)});
 const q=store.claimQualifications(3,base.map(d=>d.key));assert.equal(q.length,3);assert.equal(q[0].text,'三年经验');for(const d of q)store.saveQualifications({key:d.key,profile:qualification(d.text)});
 for(const r of snapshot)assert.deepEqual(store.db.prepare('SELECT * FROM documents WHERE source_hash=?').get(r.source_hash),r);
 assert.equal(store.status().qualification.all_fields_completed,4);assert.equal(store.claimQualifications().length,0);assert.equal(store.claim().length,0);
 const out=readJobUieProfiles({database:f.database,identity:'base',jobs:[{key:'a',content_hash:'1',description:'本科在读'},{key:'empty-spans',content_hash:'1',description:'没有经验要求'}]});
 assert.equal(out.profiles.a.qualifications[0].text,'本科在读');assert.equal(out.qualification_profiles['empty-spans'].qualifications[0].text,'没有经验要求');
 assert.equal(out.field_states.a.qualifications,'ready');
 const drafts=createStoredJobUieExtractor({database:f.database,identity:'base'});
 const reused=await drafts.extract([{key:'a',kind:'jd',text:'本科在读'},{key:'empty-spans',kind:'jd',text:'没有经验要求'},{key:'unknown',kind:'jd',text:'其他正文'}]);
 assert.equal(reused.extracted,0);assert.equal(reused.reused,2);assert.equal(reused.profiles['empty-spans'].qualifications[0].text,'没有经验要求');assert.equal(reused.profiles.unknown,undefined);
 assert.equal((await drafts.extract([{key:'a',kind:'jd',text:'正文已脱敏改变'}])).reused,0);
 await assert.rejects(()=>drafts.extract([{key:'cv',kind:'resume',text:'本科'}]),/仅支持JD/);
 const firstIdentity=await drafts.signature();assert.match(firstIdentity,/q1$/);
 f.put('a','2','本科在读');sweep(store,f.source);assert.equal(store.claim().length,0);assert.equal(store.claimQualifications().length,0);
 f.put('a','3','硕士在读');sweep(store,f.source);assert.equal(store.claim().length,1);assert.equal(store.claimQualifications().length,1);
 store.close();f.db.close();
});
test('qualification failure, restart, empty and model revision do not invalidate base extraction',async()=>{
 const f=await fixture();f.put('a','1','本科');f.put('b','1','无');let s=openJobUieStore(f.database,'base',{qualificationIdentity:'q1'});sweep(s,f.source);for(const d of s.claim())s.save({key:d.key,profile:profile(d.text)});
 const q=s.claimQualifications();s.saveQualifications({key:q[0].key,profile:qualification('虚构')});s.close();
 s=openJobUieStore(f.database,'base',{qualificationIdentity:'q1'});s.recover();const recovered=s.claimQualifications();assert.equal(recovered.length,1);s.saveQualifications({key:recovered[0].key,profile:{qualifications:[]}});
 assert.equal(s.status().qualification.jobs.empty,1);assert.equal(s.status().qualification.jobs.failed,1);assert.equal(s.status().jobs.ready,2);assert.equal(s.claim().length,0);
 for(let i=0;i<2;i++){s.db.exec('UPDATE qualifications SET retry_after=0');for(const d of s.claimQualifications())s.saveQualifications({key:d.key,error:'test failure'});}assert.equal(s.claimQualifications().length,0);s.close();
 s=openJobUieStore(f.database,'base',{qualificationIdentity:'q2'});assert.equal(s.claim().length,0);assert.equal(s.claimQualifications().length,2);assert.equal(s.db.prepare("SELECT count(*) n FROM qualifications WHERE model_identity='q1'").get().n,2);s.close();f.db.close();
});
test('source cleanup removes derived job mappings; re-admitted JD returns on scan',async()=>{
 const f=await fixture();f.put('a','1','');f.put('b','1','Python');
 const store=openJobUieStore(f.database,'m');sweep(store,f.source);assert.equal(store.status().total,2);
 f.db.exec("CREATE TABLE empty_jd_deleted(job_key TEXT PRIMARY KEY);INSERT INTO empty_jd_deleted VALUES('a');DELETE FROM jobs WHERE job_key='a'");
 sweep(store,f.source);assert.equal(store.status().total,1);assert.equal(store.status().jobs.empty||0,0);
 f.put('a','2','补到职责');sweep(store,f.source);assert.equal(store.status().total,2);
 store.close();f.db.close();
});
function sweep(store,source){while(!store.scan(source,2).complete){}}
test('all rows including unclassified sources: shared body, empty distinction, incremental edits and raw source preserved',async()=>{
 const f=await fixture();f.put('a','h1','Python');f.put('b','h2','Python');f.put('empty','h3','');
 const store=openJobUieStore(f.database,'model1');sweep(store,f.source);const batch=store.claim();assert.equal(batch.length,1);store.save({key:batch[0].key,profile:profile('Python')});
 assert.equal(store.status().jobs.ready,2);assert.equal(store.status().jobs.empty,1);
 const jobs=[{key:'a',content_hash:'h1',description:'Python'},{key:'b',content_hash:'h2',description:'Python'},{key:'empty',content_hash:'h3',description:''}];
 assert.equal(readJobUieProfiles({database:f.database,identity:'model1',jobs}).counts.indexed,2);
 const raw=f.db.prepare('SELECT raw FROM jobs WHERE job_key=?').get('a').raw;assert.equal(JSON.parse(raw).job_description,'Python');
 f.put('a','h4','Java');f.put('new','h5','SQL');
 assert.equal(readJobUieProfiles({database:f.database,identity:'model1',jobs:[{key:'a',content_hash:'h4',description:'Java'}]}).counts.stale,1);
 sweep(store,f.source);assert.equal(store.claim().length,2);assert.equal(readJobUieProfiles({database:f.database,identity:'model1',jobs:[{key:'a',content_hash:'h4',description:'Java'}]}).counts.missing,1);
 store.close();f.db.close();
});
test('restart recovers processing, valid empty is completed, invalid evidence isolated, retries bounded and model invalidation enforced',async()=>{
 const f=await fixture();f.put('a','1','body');f.put('b','2','other');let store=openJobUieStore(f.database,'model');sweep(store,f.source);const batch=store.claim();store.close();
 store=openJobUieStore(f.database,'model');store.recover();assert.equal(store.claim().length,2);
 store.save({key:batch[0].key,profile:{skills:[],tasks:[]}});store.save({key:batch[1].key,profile:profile('invented')});
 assert.equal(store.status().jobs.empty,1);assert.equal(store.status().jobs.failed,1);assert.equal(store.claim().length,0);
 store.db.exec("UPDATE documents SET retry_after=0 WHERE status='failed'");const retry=store.claim();assert.equal(retry.length,1);store.save({key:retry[0].key,error:'again'});
 store.db.exec("UPDATE documents SET retry_after=0 WHERE status='failed'");assert.equal(store.claim().length,0); // interrupted first attempt + two failures
 assert.throws(()=>readJobUieProfiles({database:f.database,identity:'different',jobs:[]}),/模型版本/);store.close();
 assert.throws(()=>openJobUieStore(f.database,'different'),/独立提取库/);f.db.close();
});
test('new salary/hash with unchanged JD reuses extraction; missing and changed text never reuse stale evidence',async()=>{
 const f=await fixture();f.put('a','1','Python');const store=openJobUieStore(f.database,'m');sweep(store,f.source);const d=store.claim()[0];store.save({key:d.key,profile:profile(d.text)});
 f.put('a','2','Python');sweep(store,f.source);assert.equal(store.claim().length,0);
 const out=readJobUieProfiles({database:f.database,identity:'m',jobs:[{key:'a',content_hash:'2',description:'Python'},{key:'b',description:'new'},{key:'a',content_hash:'2',description:'changed'}]});assert.deepEqual(out.counts,{total:3,indexed:1,empty:0,failed:0,stale:1,missing:1});store.close();f.db.close();
});
test('matching reads new background profiles without role manifests or classifier labels',async()=>{
 const f=await fixture(),modelDir=path.join(f.dir,'model');await fs.mkdir(modelDir);for(const name of ['config.json','vocab.txt','model.safetensors','uie-domain.json'])await fs.writeFile(path.join(modelDir,name),'{}');
 const identity=await createUieExtractor({directory:f.dir,modelDir,fields:['skills','tasks']}).signature();f.put('a','1','Python');const store=openJobUieStore(f.database,identity);sweep(store,f.source);const d=store.claim()[0];store.save({key:d.key,profile:profile(d.text)});
 await fs.writeFile(path.join(f.dir,'matching-job-index.json'),JSON.stringify({version:fullJobIndexVersion,backend:jobUieStoreVersion,directory:f.dir,modelDir,profileDatabase:f.database}));
 const result=await loadFullJobProfiles({dataDir:f.dir,role:'any',jobs:[{key:'a',content_hash:'1',description:'Python'}],embeddingIdentity:'different-independent-vector-model'});assert.equal(result.counts.indexed,1);assert.equal(result.profiles.a.skills[0].name,'Python');assert.equal(result.version,jobUieStoreVersion);
 store.close();f.db.close();
});
test('newly ingested JD is processed ahead of historic backlog; corrupt raw JSON does not block scanning',async()=>{
 const f=await fixture();f.put('a','1','old backlog');f.put('b','1','old backlog 2');const store=openJobUieStore(f.database,'m');sweep(store,f.source);
 f.put('z','1','fresh JD');f.db.prepare('INSERT INTO jobs VALUES(?,?,?)').run('broken','1','not json');sweep(store,f.source);
 const first=store.claim(1);assert.equal(first[0].text,'fresh JD');assert.equal(store.status().jobs.failed,1);assert.equal(store.status().total,4);store.close();f.db.close();
});
