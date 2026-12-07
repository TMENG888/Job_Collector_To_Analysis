import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {enableJdDedup,dedupStats} from './jd_dedup.mjs';

const [database,report]=process.argv.slice(2);
if(!database||!report||!path.isAbsolute(database)||!fs.existsSync(database))throw Error('Usage: node migrate_jd_dedup.mjs EXISTING_DATABASE REPORT');
const db=new DatabaseSync(database);db.exec('PRAGMA busy_timeout=60000; PRAGMA temp_store=FILE; PRAGMA cache_size=-8192; PRAGMA journal_mode=WAL');
try{
 const before={};for(const table of ['jobs','memberships','job_versions','labels','snapshots','analyses'])before[table]=Number(db.prepare(`SELECT count(*) n FROM ${table}`).get().n);
 const started=Date.now(),result=enableJdDedup(db);
 const after={};for(const table of Object.keys(before))after[table]=Number(db.prepare(`SELECT count(*) n FROM ${table}`).get().n);
 for(const table of ['job_versions','labels','snapshots','analyses'])if(before[table]!==after[table])throw Error('History count changed: '+table);
 const checks={
  duplicate_groups:Number(db.prepare("SELECT count(*) n FROM (SELECT json_extract(raw,'$.job_description') body FROM jobs WHERE trim(COALESCE(json_extract(raw,'$.job_description'),''),char(9)||char(10)||char(13)||' ')<>'' GROUP BY body HAVING count(*)>1)").get().n),
  missing_aliases:Number(db.prepare('SELECT count(*) n FROM jd_source_jobs s LEFT JOIN jd_aliases a ON s.job_key=a.source_key WHERE a.source_key IS NULL').get().n),
  orphan_memberships:Number(db.prepare('SELECT count(*) n FROM memberships m LEFT JOIN jobs j ON m.job_key=j.job_key WHERE j.job_key IS NULL').get().n),
  orphan_aliases:Number(db.prepare('SELECT count(*) n FROM jd_aliases a LEFT JOIN jobs j ON a.canonical_key=j.job_key WHERE j.job_key IS NULL').get().n),
  dirty:Number(db.prepare('SELECT count(*) n FROM jd_dirty').get().n),
  integrity:db.prepare('PRAGMA quick_check').all(),
 };
 const output={database,at:new Date().toISOString(),duration_ms:Date.now()-started,before,after,...result,checks};
 fs.mkdirSync(path.dirname(report),{recursive:true});fs.writeFileSync(report,JSON.stringify(output,null,2));console.log(JSON.stringify(output));
 if(Object.entries(checks).some(([k,v])=>k==='integrity'?v.some(r=>Object.values(r)[0]!=='ok'):v!==0))throw Error('Migration validation failed; see report');
 db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}finally{db.close();}
