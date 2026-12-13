// Immutable processing versions are shared by batches. Published batch IDs keep
// their original membership and content hashes even after source jobs change.
export function ensureProcessingSchema(db){
  const existing=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").get();
  if(!existing)db.exec('PRAGMA auto_vacuum=INCREMENTAL');
  db.exec(`CREATE TABLE IF NOT EXISTS processed(job_key TEXT PRIMARY KEY,content_hash TEXT NOT NULL,rules_hash TEXT NOT NULL,data TEXT NOT NULL,processed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS run_items(run_id TEXT,job_key TEXT,content_hash TEXT NOT NULL,input_usable INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(run_id,job_key));
    CREATE TABLE IF NOT EXISTS processed_versions(job_key TEXT,content_hash TEXT,rules_hash TEXT,data TEXT NOT NULL,PRIMARY KEY(job_key,content_hash,rules_hash));
    CREATE TABLE IF NOT EXISTS run_members(run_id TEXT,job_key TEXT,content_hash TEXT,rules_hash TEXT,input_usable INTEGER NOT NULL,PRIMARY KEY(run_id,job_key));
    CREATE INDEX IF NOT EXISTS run_members_version ON run_members(job_key,content_hash,rules_hash);
    CREATE TABLE IF NOT EXISTS batch_pins(run_id TEXT PRIMARY KEY,reason TEXT NOT NULL,pinned_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS processing_cache_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  if(!existing)db.prepare("INSERT OR IGNORE INTO processing_cache_meta VALUES('retention_ready','1')").run();
}

export function batchItems(db,run,{usableOnly=false}={}){
  const clause=usableOnly?' AND m.input_usable=1':'';
  if(run.storageVersion===2)return db.prepare(`SELECT m.job_key,m.content_hash,m.input_usable,v.data FROM run_members m
    JOIN processed_versions v USING(job_key,content_hash,rules_hash) WHERE m.run_id=?${clause} ORDER BY m.job_key`).iterate(run.id);
  return db.prepare(`SELECT m.job_key,m.content_hash,m.input_usable,m.data FROM run_items m WHERE m.run_id=?${clause} ORDER BY m.job_key`).iterate(run.id);
}

export function retentionPlan(db,{keepRecent=3,minAgeMs=10*60*1000,now=Date.now(),references=[]}={}){
  const runs=db.prepare('SELECT data FROM runs ORDER BY rowid DESC').all().map(r=>JSON.parse(r.data));
  const pins=new Set(db.prepare('SELECT run_id FROM batch_pins').all().map(r=>r.run_id));
  for(const id of references)pins.add(id);
  const counts=new Map(),keep=[],remove=[];
  for(const run of runs){
    const group=run.rulesHash||'',n=counts.get(group)||0;
    if(run.status==='completed'&&run.automatic)counts.set(group,n+1);
    const age=now-Date.parse(run.finishedAt||run.startedAt);
    const retained=pins.has(run.id)||run.automatic!==true||run.status==='running'||!Number.isFinite(age)||age<minAgeMs||
      (run.status==='completed'&&n<keepRecent);
    (retained?keep:remove).push(run);
  }
  return {keep,remove,pins:[...pins]};
}

export function pruneProcessingBatches(db,options={}){
  if(db.prepare("SELECT value FROM processing_cache_meta WHERE key='retention_ready'").get()?.value!=='1')return {skipped:'legacy_reference_audit_required'};
  db.exec('BEGIN IMMEDIATE');
  try{
    const plan=retentionPlan(db,options);
    for(const run of plan.remove){
      db.prepare('DELETE FROM run_members WHERE run_id=?').run(run.id);
      db.prepare('DELETE FROM run_items WHERE run_id=?').run(run.id);
      db.prepare('DELETE FROM runs WHERE id=?').run(run.id);
    }
    if(plan.remove.length)db.exec(`DELETE FROM processed_versions AS v WHERE
      NOT EXISTS(SELECT 1 FROM run_members m WHERE m.job_key=v.job_key AND m.content_hash=v.content_hash AND m.rules_hash=v.rules_hash)
      AND NOT EXISTS(SELECT 1 FROM processed p WHERE p.job_key=v.job_key AND p.content_hash=v.content_hash AND p.rules_hash=v.rules_hash)`);
    const result={removed:plan.remove.length,kept:plan.keep.length,at:new Date().toISOString()};
    db.prepare("INSERT OR REPLACE INTO processing_cache_meta VALUES('last_retention',?)").run(JSON.stringify(result));
    db.exec('COMMIT');
    db.exec('PRAGMA incremental_vacuum(256)');
    return result;
  }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
}
