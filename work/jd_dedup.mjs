import fs from 'node:fs';
import {createHash} from 'node:crypto';

const schema=fs.readFileSync(new URL('./jd_dedup_schema.sql',import.meta.url),'utf8');
const flush=fs.readFileSync(new URL('./jd_dedup_flush.sql',import.meta.url),'utf8');
export const dedupEnabled=db=>db.prepare("SELECT value FROM metadata WHERE key='jd_exact_dedup'").get()?.value==='v1';
export function jdGroup(key,raw){
 const body=String((typeof raw==='string'?JSON.parse(raw):raw).job_description||'');
 return body.trim()?'JD:'+createHash('sha256').update(body).digest('hex'):'KEY:'+key;
}
export function flushJdDedup(db){if(dedupEnabled(db)&&db.prepare('SELECT 1 FROM jd_dirty LIMIT 1').get())db.exec(flush);}
export function enableJdDedup(db){
 if(dedupEnabled(db))return dedupStats(db);
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(schema);
  const put=db.prepare('INSERT INTO jd_source_jobs VALUES(?,?,?,?,?,?,?,?)');
  for(const j of db.prepare('SELECT * FROM jobs').iterate())put.run(j.job_key,j.platform,j.job_id,j.content_hash,j.raw,j.observation,j.updated_at,jdGroup(j.job_key,j.raw));
  db.exec("INSERT INTO jd_source_memberships SELECT * FROM memberships; INSERT INTO metadata VALUES('jd_exact_dedup','v1')");
  flushJdDedup(db);
  db.exec("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'");
  const result=dedupStats(db);
  db.prepare("INSERT OR REPLACE INTO metadata VALUES('jd_exact_dedup_migration',?)").run(JSON.stringify({at:new Date().toISOString(),...result}));
  db.exec('COMMIT');return result;
 }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
}
export function dedupStats(db){
 if(!dedupEnabled(db))return {enabled:false};
 const count=table=>Number(db.prepare(`SELECT count(*) n FROM ${table}`).get().n);
 const originals=count('jd_source_jobs'),canonical=count('jobs');
 return {enabled:true,rule:'exact_nonblank_body',originals,canonical,merged:originals-canonical,original_memberships:count('jd_source_memberships'),canonical_memberships:count('memberships'),groups_with_duplicates:Number(db.prepare('SELECT count(*) n FROM (SELECT canonical_key FROM jd_aliases GROUP BY canonical_key HAVING count(*)>1)').get().n)};
}
export function dedupSources(db,key,{limit=100,offset=0}={}){
 if(!dedupEnabled(db))return {enabled:false,sources:[]};
 const canonical=db.prepare('SELECT canonical_key FROM jd_aliases WHERE source_key=?').get(key)?.canonical_key;
 if(!canonical)return {enabled:true,canonical_key:null,total:0,sources:[]};
 const total=Number(db.prepare('SELECT count(*) n FROM jd_aliases WHERE canonical_key=?').get(canonical).n);
 const sources=db.prepare('SELECT s.* FROM jd_source_jobs s JOIN jd_aliases a ON s.job_key=a.source_key WHERE a.canonical_key=? ORDER BY s.job_key LIMIT ? OFFSET ?').all(canonical,Math.max(1,Math.min(200,Number(limit)||100)),Math.max(0,Number(offset)||0)).map(s=>({key:s.job_key,content_hash:s.content_hash,raw:JSON.parse(s.raw),memberships:db.prepare('SELECT * FROM jd_source_memberships WHERE job_key=?').all(s.job_key)}));
 return {enabled:true,canonical_key:canonical,total,sources};
}
