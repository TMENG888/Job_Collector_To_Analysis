import path from 'node:path';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {PROCESSING_HASH} from './job_processing_rules.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
import {batchItems} from './processing_cache_schema.mjs';
export function processingDirectory(dataDir){
  let config;try{config=JSON.parse(fs.readFileSync(path.join(dataDir,'processing-storage.json'),'utf8'));}catch(error){if(error.code!=='ENOENT')throw Error('处理缓存存储配置不可读取');}
  if(config){if(typeof config.directory!=='string'||!path.isAbsolute(config.directory)||!fs.existsSync(config.directory))throw Error('处理缓存目录不可用，请检查配置的数据盘；不会改用其他磁盘');return path.resolve(config.directory);}
  return path.join('E:/Codex/work/job-data-processing',createHash('sha256').update(path.resolve(dataDir)).digest('hex').slice(0,16));
}
export function publishedProcessingBatch(dataDir){
  const file=path.join(processingDirectory(dataDir),'processing.sqlite');
  if(!fs.existsSync(file))return null;
  const db=new DatabaseSync(file,{readOnly:true});
  try{db.exec('PRAGMA busy_timeout=3000');if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").get())return null;const row=db.prepare("SELECT data FROM runs WHERE json_extract(data,'$.automatic')=1 AND json_extract(data,'$.status')='completed' AND json_extract(data,'$.rulesHash')=? ORDER BY rowid DESC LIMIT 1").get(PROCESSING_HASH);
    if(!row)return null;const run=JSON.parse(row.data);return {inputFile:`kb://processed/${run.id}`,run};
  }finally{db.close();}
}
export function openProcessedCache(dataDir){
  const file=path.join(processingDirectory(dataDir),'processing.sqlite');
  if(!fs.existsSync(file))return {get:()=>null,close:()=>{}};
  const db=new DatabaseSync(file,{readOnly:true});db.exec('PRAGMA busy_timeout=1000');
  try{const statement=db.prepare('SELECT data FROM processed WHERE job_key=? AND content_hash=? AND rules_hash=?');
    return {get:(key,hash)=>{const row=statement.get(key,hash,PROCESSING_HASH);return row?JSON.parse(row.data):null;},close:()=>db.close()};
  }catch(error){db.close();throw error;}
}
export function readProcessingBatch(dataDir,id,{metadataOnly=false}={}){
  if(!/^[a-f0-9-]{36}$/.test(String(id)))throw Error('清洗批次标识无效');
  // Pin before handing out an input: cleanup and readers serialize this short
  // transaction, so a returned historical ID cannot be pruned underneath it.
  const file=path.join(processingDirectory(dataDir),'processing.sqlite');
  if(!fs.existsSync(file))throw Error('清洗批次尚未完成，请先执行清洗');
  const cache=new DatabaseSync(file);
  try{
    cache.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS batch_pins(run_id TEXT PRIMARY KEY,reason TEXT NOT NULL,pinned_at TEXT NOT NULL); BEGIN IMMEDIATE');
    const run=JSON.parse(cache.prepare('SELECT data FROM runs WHERE id=?').get(id)?.data||'null');
    if(run?.status!=='completed')throw Error('清洗批次尚未完成，请先执行清洗');
    if(run.rulesHash!==PROCESSING_HASH)throw Error('清洗规则已更新，请重新执行清洗后接入洞察');
    cache.prepare('INSERT OR IGNORE INTO batch_pins VALUES(?,?,?)').run(id,'batch_reader',new Date().toISOString());
    cache.exec('COMMIT');
    if(metadataOnly)return run;
    const db=new DatabaseSync(knowledgeDatabasePath(dataDir),{readOnly:true});
    try{db.exec('PRAGMA busy_timeout=3000; BEGIN');
      const version=db.prepare('SELECT raw FROM job_versions WHERE job_key=? AND content_hash=?');
      const rows=[];
      for(const item of batchItems(cache,run,{usableOnly:true})){
        const original=version.get(item.job_key,item.content_hash);if(!original)throw Error('清洗批次对应的岗位原文版本缺失，请重新清洗');
        rows.push({...JSON.parse(original.raw),knowledge_key:item.job_key,knowledge_hash:item.content_hash,knowledge_processing:JSON.parse(item.data)});
      }
      if(rows.length!==run.ready)throw Error('清洗批次记录不完整，请重新执行清洗');
      return {rows,revision:run.revision,processing_batch:run};
    }finally{db.close();}
  }finally{cache.close();}
}
