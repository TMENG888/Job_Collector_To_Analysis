// Explicit live acceptance against Docker/HDFS, using an isolated small copy.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {prepareHadoopFacts} from './insight-query-hadoop.mjs';
import {openQueryDatabase} from './insight-query-store.mjs';
import {materializeRole} from './insight-query-worker.mjs';
import {roleClassifier} from './role-classifier-registry.mjs';
const [original,work,output]=process.argv.slice(2);if(!original||!work||!output)throw Error('请指定来源库、独立测试目录和验收目录');
await fs.mkdir(work,{recursive:true});const directory=await fs.mkdtemp(path.join(work,'hadoop-increment-'));
const source=new DatabaseSync(path.join(directory,'source.sqlite')),target=openQueryDatabase(path.join(directory,'facts.sqlite')),read=new DatabaseSync(original,{readOnly:true});
try{
  source.exec("CREATE TABLE jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT);CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);INSERT INTO metadata VALUES('revision','1');CREATE TABLE tasks(task_id TEXT,archived INTEGER);INSERT INTO tasks VALUES('test',0);CREATE TABLE memberships(task_id TEXT,job_key TEXT)");
  for(const row of read.prepare("SELECT job_key,content_hash,raw FROM jobs WHERE json_extract(raw,'$.job_name') LIKE '%数据分析%' AND length(json_extract(raw,'$.job_description')) BETWEEN 100 AND 2000 LIMIT 3").all()){source.prepare('INSERT INTO jobs VALUES(?,?,?)').run(row.job_key,row.content_hash,row.raw);source.prepare("INSERT INTO memberships VALUES('test',?)").run(row.job_key);}
  assert.equal(source.prepare('SELECT count(*) n FROM jobs').get().n,3);
  const model=roleClassifier('数据分析');assert.ok(model);let calls=0;const match=row=>{calls++;return model.match(row);};
  const first=await prepareHadoopFacts({source,target}),a=materializeRole({source,target,model:{...model.metadata,role:'数据分析'},match,requirePrepared:true});assert.equal(first.rows,3);assert.equal(a.classified,3);
  const reused=await prepareHadoopFacts({source,target});assert.equal(reused.rows,0);assert.equal(materializeRole({source,target,model:{...model.metadata,role:'数据分析'},match,requirePrepared:true}).reused,true);
  const row=source.prepare('SELECT * FROM jobs LIMIT 1').get(),raw=JSON.parse(row.raw);raw.job_description+=' 本段为隔离增量验收内容。';const value=JSON.stringify(raw),hash=createHash('sha256').update(value).digest('hex');source.prepare('UPDATE jobs SET content_hash=?,raw=? WHERE job_key=?').run(hash,value,row.job_key);source.exec("UPDATE metadata SET value='2'");
  const changed=await prepareHadoopFacts({source,target}),b=materializeRole({source,target,model:{...model.metadata,role:'数据分析'},match,requirePrepared:true});assert.equal(changed.rows,1);assert.equal(b.classified,1);assert.equal(calls,4);
  const result={isolated:true,sourceRows:3,initialPrepared:first.rows,unchangedPrepared:reused.rows,changedPrepared:changed.rows,totalClassifierCalls:calls,firstBatch:first.batch,changedBatch:changed.batch,paidModelRequests:0};await fs.writeFile(path.join(output,'live-increment-verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{read.close();source.close();target.close();}
