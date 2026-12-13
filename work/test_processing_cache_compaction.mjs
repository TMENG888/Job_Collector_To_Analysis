import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ensureProcessingSchema,pruneProcessingBatches,batchItems} from './processing_cache_schema.mjs';
import {compactProcessingCache,auditProcessingReferences} from './processing_cache_compaction.mjs';
import {readProcessingBatch} from './job_processing_cache.mjs';
import {PROCESSING_HASH} from './job_processing_rules.mjs';

const root='E:/Codex/work/20261207-cache-compaction/tests';await fs.mkdir(root,{recursive:true});
async function fixture(){
  const dir=await fs.mkdtemp(path.join(root,'case-')),source=path.join(dir,'processing.sqlite'),db=new DatabaseSync(source);
  db.exec(`CREATE TABLE processed(job_key TEXT PRIMARY KEY,content_hash TEXT,rules_hash TEXT,data TEXT,processed_at TEXT);
    CREATE TABLE runs(id TEXT PRIMARY KEY,data TEXT);CREATE TABLE run_items(run_id TEXT,job_key TEXT,content_hash TEXT,input_usable INTEGER,data TEXT,PRIMARY KEY(run_id,job_key));`);
  const runs=[];
  for(let i=0;i<12;i++){
    const id=randomUUID(),run={id,automatic:true,status:'completed',completed:2,ready:2,rulesHash:PROCESSING_HASH,startedAt:new Date(1700000000000+i*1000).toISOString(),finishedAt:new Date(1700000000000+i*1000).toISOString()};runs.push(run);
    db.prepare('INSERT INTO runs VALUES(?,?)').run(id,JSON.stringify(run));
    for(let j=0;j<2;j++)db.prepare('INSERT INTO run_items VALUES(?,?,?,?,?)').run(id,'job-'+j,'hash-'+j,1,JSON.stringify({fields:{title:'岗位'+j,body:'职责内容'.repeat(1000)},rulesHash:PROCESSING_HASH}));
  }
  for(let j=0;j<2;j++){const r=db.prepare('SELECT * FROM run_items WHERE run_id=? AND job_key=?').get(runs[0].id,'job-'+j);db.prepare('INSERT INTO processed VALUES(?,?,?,?,?)').run(r.job_key,r.content_hash,PROCESSING_HASH,r.data,'2026-01-01');}
  db.close();return {dir,source,runs};
}

test('compaction keeps referenced and current batches byte-identical, shares text, and leaves source intact',async()=>{
  const f=await fixture(),destination=path.join(f.dir,'compact.sqlite'),before=(await fs.stat(f.source)).size;
  const result=compactProcessingCache({...f,destination,references:[f.runs[0].id]});
  assert.equal(result.verified,true);assert.equal(result.preserved.length,4);assert.equal(result.removed.length,8);
  assert.equal((await fs.stat(f.source)).size,before);
  const db=new DatabaseSync(destination);assert.equal(db.prepare('SELECT count(*) n FROM processed_versions').get().n,2);assert.equal(db.prepare('SELECT count(*) n FROM run_members').get().n,8);
  assert.equal(db.prepare('SELECT count(*) n FROM run_items').get().n,0);
  assert.equal([...batchItems(db,{...f.runs[0],storageVersion:2})].length,2);
  const cleanup=pruneProcessingBatches(db,{keepRecent:1,minAgeMs:0});assert.equal(cleanup.kept,2);assert.equal(db.prepare('SELECT count(*) n FROM processed_versions').get().n,2);db.close();
  assert.ok(result.destinationBytes<before);
  assert.throws(()=>compactProcessingCache({...f,destination}),/new file/);
});

test('legacy caches cannot prune without reference audit; incomplete retained snapshots abort migration',async()=>{
  const f=await fixture(),db=new DatabaseSync(f.source);ensureProcessingSchema(db);
  assert.equal(pruneProcessingBatches(db,{minAgeMs:0}).skipped,'legacy_reference_audit_required');
  db.prepare('DELETE FROM run_items WHERE run_id=? AND job_key=?').run(f.runs[11].id,'job-0');db.close();
  assert.throws(()=>compactProcessingCache({...f,destination:path.join(f.dir,'invalid.sqlite')}),/Source batch incomplete/);
});

test('reading pins a batch before retention, missing versions cannot silently produce a partial result',async()=>{
  const f=await fixture(),destination=path.join(f.dir,'compact.sqlite');compactProcessingCache({...f,destination,references:[f.runs[0].id]});
  const data=path.join(f.dir,'data');await fs.mkdir(data);await fs.writeFile(path.join(data,'processing-storage.json'),JSON.stringify({directory:f.dir}));
  // Point at v2 using the normal production filename, after keeping original fixture.
  await fs.rename(f.source,path.join(f.dir,'original.sqlite'));await fs.rename(destination,f.source);
  const id=f.runs[9].id;assert.equal(readProcessingBatch(data,id,{metadataOnly:true}).id,id);
  const db=new DatabaseSync(f.source);pruneProcessingBatches(db,{keepRecent:1,minAgeMs:0});assert.ok(db.prepare('SELECT id FROM runs WHERE id=?').get(id));
  assert.equal(db.prepare('SELECT count(*) n FROM batch_pins').get().n,2);
  db.prepare('DELETE FROM processed_versions WHERE job_key=?').run('job-0');db.close();
  const knowledge=path.join(f.dir,'knowledge.sqlite'),sourceDb=new DatabaseSync(knowledge);
  sourceDb.exec('CREATE TABLE job_versions(job_key TEXT,content_hash TEXT,raw TEXT)');
  for(let j=0;j<2;j++)sourceDb.prepare('INSERT INTO job_versions VALUES(?,?,?)').run('job-'+j,'hash-'+j,JSON.stringify({job_id:String(j)}));sourceDb.close();
  await fs.writeFile(path.join(data,'knowledge-storage.json'),JSON.stringify({database:knowledge}));
  assert.throws(()=>readProcessingBatch(data,id),/记录不完整/);
});

test('reference audit protects IDs from config and persisted reports',async()=>{
  const f=await fixture(),data=path.join(f.dir,'refs');await fs.mkdir(data);
  await fs.writeFile(path.join(data,'config.json'),JSON.stringify({inputFile:'kb://processed/'+f.runs[0].id}));
  const database=path.join(f.dir,'knowledge.sqlite'),db=new DatabaseSync(database);
  db.exec('CREATE TABLE insight_report_snapshots(metadata TEXT,report TEXT)');db.prepare('INSERT INTO insight_report_snapshots VALUES(?,?)').run('{}',JSON.stringify({input_file:'kb://processed/'+f.runs[1].id}));db.close();
  const audit=await auditProcessingReferences({...f,database,roots:[data]});
  assert.deepEqual(new Set(audit.referenced.map(r=>r.id)),new Set([f.runs[0].id,f.runs[1].id]));
});

test('automatic retention preserves manually created, pinned and recent batches; obsolete versions are collected',()=>{
  const db=new DatabaseSync(':memory:');ensureProcessingSchema(db);
  for(let i=0;i<20;i++){
    const run={id:String(i),status:'completed',automatic:i!==0,rulesHash:'rules',startedAt:'2020-01-01'};
    db.prepare('INSERT INTO runs VALUES(?,?)').run(run.id,JSON.stringify(run));db.prepare('INSERT INTO processed_versions VALUES(?,?,?,?)').run('j','h'+i,'rules','{}');
    db.prepare('INSERT INTO run_members VALUES(?,?,?,?,?)').run(run.id,'j','h'+i,'rules',1);
  }
  db.prepare('INSERT INTO batch_pins VALUES(?,?,?)').run('1','reference','2020-01-01');
  const result=pruneProcessingBatches(db,{minAgeMs:0});assert.equal(result.kept,5);
  assert.equal(db.prepare('SELECT count(*) n FROM processed_versions').get().n,5);db.close();
});
