import fs from 'node:fs';
import path from 'node:path';
import {createHash,createDecipheriv} from 'node:crypto';
import {brotliDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {ensureProcessingSchema,batchItems,retentionPlan} from './processing_cache_schema.mjs';

const hash=()=>createHash('sha256');
const digestRow=(h,row)=>h.update(JSON.stringify(row)+'\n');
const hasTable=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

export async function auditProcessingReferences({source,database,roots=[],sessionDirectory}){
  const db=new DatabaseSync(source,{readOnly:true});let ids;
  try{ids=new Set(db.prepare('SELECT id FROM runs').all().map(r=>r.id));}finally{db.close();}
  const found=new Map();let files=0,sessions=0;
  const scan=(text,origin)=>{for(const m of text.matchAll(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi))if(ids.has(m[0])){if(!found.has(m[0]))found.set(m[0],new Set());found.get(m[0]).add(origin);}};
  function walk(directory){
    if(!fs.existsSync(directory))return;
    for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
      if(entry.isSymbolicLink()||['node_modules','.git','browser-profiles','desktop-runtime','logs','temp'].includes(entry.name))continue;
      const file=path.join(directory,entry.name);
      if(entry.isDirectory())walk(file);
      else if(entry.isFile()&&/\.(json|jsonl|ndjson)$/i.test(entry.name)){
        const fd=fs.openSync(file,'r'),buffer=Buffer.alloc(1024*1024);let tail='';
        try{let n;while((n=fs.readSync(fd,buffer))){const text=tail+buffer.toString('utf8',0,n);scan(text,file);tail=text.slice(-80);}}finally{fs.closeSync(fd);}files++;
      }
    }
  }
  for(const root of roots)walk(root);
  if(database){const sourceDb=new DatabaseSync(database,{readOnly:true});try{
    for(const [table,columns]of [['insight_report_snapshots',['metadata','report']],['snapshots',['rows_json']]]){
      if(!hasTable(sourceDb,table))continue;
      for(const row of sourceDb.prepare(`SELECT ${columns.join(',')} FROM ${table}`).iterate())for(const col of columns)scan(row[col]||'',table+'.'+col);
    }
  }finally{sourceDb.close();}}
  if(sessionDirectory&&fs.existsSync(sessionDirectory)){
    const encrypted=fs.readdirSync(sessionDirectory).filter(f=>/^[a-f0-9-]{36}(?:\.deleted)?\.json$/i.test(f));
    if(encrypted.length){
      const {windowsProtect}=await import('./job_assistant_credentials.mjs');
      const wrapped=JSON.parse(fs.readFileSync(path.join(sessionDirectory,'key.json'),'utf8'));
      const key=Buffer.from(await windowsProtect('decrypt',wrapped.encrypted),'base64');
      for(const name of encrypted){
        const value=JSON.parse(fs.readFileSync(path.join(sessionDirectory,name),'utf8'));
        const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(value.iv,'base64'));decipher.setAuthTag(Buffer.from(value.tag,'base64'));
        const bytes=Buffer.concat([decipher.update(Buffer.from(value.data,'base64')),decipher.final()]);
        const text=(value.compression==='brotli'?brotliDecompressSync(bytes,{maxOutputLength:20*1024*1024}):bytes).toString('utf8');
        JSON.parse(text);scan(text,'session:'+name);sessions++;
      }
    }
  }
  return {files,sessions,referenced:[...found].map(([id,origins])=>({id,origins:[...origins]}))};
}

// Creates a new database only. Switching paths and deleting the old database
// are deliberately separate operations after verification and writer shutdown.
export function compactProcessingCache({source,destination,references=[],keepRecent=3,onProgress=()=>{}}){
  if(path.resolve(source)===path.resolve(destination)||fs.existsSync(destination))throw Error('Destination must be a new file');
  fs.mkdirSync(path.dirname(destination),{recursive:true});
  const src=new DatabaseSync(source,{readOnly:true}),dst=new DatabaseSync(destination);let result;
  try{
    src.exec('PRAGMA busy_timeout=5000; BEGIN');ensureProcessingSchema(dst);
    dst.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL');
    const allowed=new Set(['processed','runs','run_items','processed_versions','run_members','batch_pins','processing_cache_meta','deleted_job_keys']);
    const unknown=src.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().filter(r=>!allowed.has(r.name));
    if(unknown.length)throw Error('Unknown tables require migration review: '+unknown.map(t=>t.name).join(','));
    const sourceRuns=src.prepare('SELECT id,data FROM runs ORDER BY rowid').all();
    // Plan from a small metadata-only mirror; source remains strictly read-only.
    dst.exec('BEGIN');
    const putRun=dst.prepare('INSERT INTO runs VALUES(?,?)');for(const row of sourceRuns)putRun.run(row.id,row.data);
    const pin=dst.prepare('INSERT OR IGNORE INTO batch_pins VALUES(?,?,?)');
    if(hasTable(src,'batch_pins'))for(const p of src.prepare('SELECT * FROM batch_pins').iterate())pin.run(p.run_id,p.reason,p.pinned_at);
    for(const id of references){if(!sourceRuns.some(r=>r.id===id))throw Error('Referenced batch missing: '+id);pin.run(id,'reference_audit',new Date().toISOString());}
    const plan=retentionPlan(dst,{keepRecent,minAgeMs:0});
    for(const run of plan.remove)dst.prepare('DELETE FROM runs WHERE id=?').run(run.id);
    const processedHash=hash(),put=dst.prepare('INSERT INTO processed VALUES(?,?,?,?,?)');let processed=0;
    for(const r of src.prepare('SELECT * FROM processed ORDER BY job_key').iterate()){
      const row=[r.job_key,r.content_hash,r.rules_hash,r.data,r.processed_at];put.run(...row);digestRow(processedHash,row);processed++;
    }
    dst.exec('COMMIT');
    const version=dst.prepare('INSERT OR IGNORE INTO processed_versions VALUES(?,?,?,?)'),member=dst.prepare('INSERT INTO run_members VALUES(?,?,?,?,?)');
    const fingerprints=[];
    for(const run of [...plan.keep].reverse()){
      const digest=hash();let rows=0,ready=0;dst.exec('BEGIN');
      for(const r of batchItems(src,run)){
        version.run(r.job_key,r.content_hash,run.rulesHash,r.data);
        member.run(run.id,r.job_key,r.content_hash,run.rulesHash,r.input_usable);
        digestRow(digest,[r.job_key,r.content_hash,r.input_usable,r.data]);rows++;ready+=Number(r.input_usable===1);
      }
      if(run.status==='completed'&&(rows!==run.completed||ready!==run.ready))throw Error('Source batch incomplete: '+run.id);
      dst.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify({...run,storageVersion:2}),run.id);
      dst.exec('COMMIT');fingerprints.push({id:run.id,rows,ready,sha256:digest.digest('hex')});onProgress({batch:run.id,rows});
    }
    if(hasTable(src,'deleted_job_keys')){
      dst.exec('CREATE TABLE deleted_job_keys(job_key TEXT PRIMARY KEY); BEGIN');
      for(const row of src.prepare('SELECT job_key FROM deleted_job_keys').iterate())dst.prepare('INSERT INTO deleted_job_keys VALUES(?)').run(row.job_key);
      for(const table of ['processed','run_items','run_members','processed_versions'])dst.exec(`CREATE TRIGGER deletion_guard_${table} BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM deleted_job_keys WHERE job_key=NEW.job_key) BEGIN SELECT RAISE(IGNORE); END`);
      dst.exec('COMMIT');
    }
    const verifyProcessed=hash();for(const r of dst.prepare('SELECT * FROM processed ORDER BY job_key').iterate())digestRow(verifyProcessed,[r.job_key,r.content_hash,r.rules_hash,r.data,r.processed_at]);
    const currentSha256=processedHash.digest('hex');if(verifyProcessed.digest('hex')!==currentSha256)throw Error('Current cache hash differs');
    for(const expected of fingerprints){
      const digest=hash();let rows=0;for(const r of batchItems(dst,{id:expected.id,storageVersion:2})){digestRow(digest,[r.job_key,r.content_hash,r.input_usable,r.data]);rows++;}
      if(rows!==expected.rows||digest.digest('hex')!==expected.sha256)throw Error('Preserved batch hash differs: '+expected.id);
    }
    const check=dst.prepare('PRAGMA integrity_check').all();if(check.length!==1||Object.values(check[0])[0]!=='ok')throw Error('Destination integrity check failed');
    const sourceBytes=fs.statSync(source).size;
    result={verified:true,source,destination,sourceBytes,processed,currentSha256,preserved:fingerprints,removed:plan.remove.map(r=>({id:r.id,startedAt:r.startedAt,status:r.status})),pinned:plan.pins};
    dst.prepare("INSERT OR REPLACE INTO processing_cache_meta VALUES('compaction',?)").run(JSON.stringify({at:new Date().toISOString(),oldBytes:sourceBytes,removed:plan.remove.length,preserved:plan.keep.length}));
  }finally{src.close();dst.close();}
  result.destinationBytes=fs.statSync(destination).size;result.savedBytes=result.sourceBytes-result.destinationBytes;
  return result;
}
