import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {setImmediate as yieldLoop} from 'node:timers/promises';
import {vectorTextChunks,cosine} from './resume_vector_matching.mjs';
import {redactClassifierText as redact} from './insight-classifier-input.mjs';
import {readTextcnnProfiles,textcnnIdentity,textcnnBackend} from './job_textcnn.mjs';
import {fullJobIndexConfig} from './matching_job_index.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
export const semanticIndexVersion='textcnn-full-fields-incremental-v1';
export const sha=s=>createHash('sha256').update(s).digest('hex');
export const vectorKey=({identity,textType,text})=>sha(identity+'\n'+textType+'\n'+text);
export async function semanticIndexConfig(dataDir){
 let c;try{c=JSON.parse(await fs.readFile(path.join(dataDir,'job-semantic-index.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(c.version!==semanticIndexVersion||!path.isAbsolute(c.directory||'')||c.batchSize!==1000||!Number.isFinite(c.tailAfterMs)||c.tailAfterMs<0)throw Error('增量向量索引配置无效');
 return c.enabled===false?null:c;
}
export function openSemanticStore(directory,{readOnly=false}={}){
 if(!readOnly)fsSync.mkdirSync(directory,{recursive:true});
 const db=new DatabaseSync(path.join(directory,'index.sqlite'),{readOnly});db.exec('PRAGMA busy_timeout=15000');
 if(!readOnly)db.exec(`PRAGMA journal_mode=DELETE;
 CREATE TABLE IF NOT EXISTS vectors(id TEXT PRIMARY KEY,identity TEXT,type TEXT,vector BLOB);
 CREATE TABLE IF NOT EXISTS jobs(key TEXT PRIMARY KEY,content_hash TEXT,model_identity TEXT,body_hash TEXT,candidate_hash TEXT,status TEXT,profile TEXT,first_seen INTEGER,updated_at TEXT);
 CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT);
 CREATE INDEX IF NOT EXISTS semantic_queue ON jobs(status,first_seen);`);
 const get=db.prepare('select identity,type,vector from vectors where id=?');
 const cache={get(args){const r=get.get(vectorKey(args));if(!r)return null;const bytes=Buffer.from(r.vector);if(bytes.length%8)throw Error('向量缓存字节无效');return {identity:r.identity,textType:r.type,vector:Array.from(new Float64Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/8))};},set(args){if(readOnly)throw Error('只读向量库');db.prepare('insert or replace into vectors values(?,?,?,?)').run(vectorKey(args),args.identity,args.textType,Buffer.from(new Float64Array(args.vector).buffer));}};
 const meta=(key,value)=>value===undefined?db.prepare('select value from metadata where key=?').get(key)?.value:db.prepare('insert or replace into metadata values(?,?)').run(key,String(value));
 function status(){return {version:semanticIndexVersion,revision:Number(meta('revision')||0),jobs:Object.fromEntries(db.prepare('select status,count(*) n from jobs group by status').all().map(r=>[r.status,r.n])),vectors:db.prepare('select count(*) n from vectors').get().n};}
 return {db,cache,meta,status,close:()=>db.close()};
}
export async function scanSemanticJobs({store,sourceDatabase,modelIdentity}){
 const source=new DatabaseSync(sourceDatabase,{readOnly:true}),seen=new Set();let changed=0;
 const existing=new Map(store.db.prepare('select key,content_hash,model_identity from jobs').all().map(r=>[r.key,r]));
 const put=store.db.prepare("insert into jobs(key,content_hash,model_identity,status,first_seen,updated_at) values(?,?,?,'pending',?,?) on conflict(key) do update set content_hash=excluded.content_hash,model_identity=excluded.model_identity,status='pending',profile=NULL,body_hash=NULL,candidate_hash=NULL,first_seen=excluded.first_seen,updated_at=excluded.updated_at");
 try{store.db.exec('BEGIN');for(const r of source.prepare('select job_key,content_hash from jobs').iterate()){
  seen.add(r.job_key);const old=existing.get(r.job_key);if(old?.content_hash===r.content_hash&&old.model_identity===modelIdentity)continue;
  put.run(r.job_key,r.content_hash,modelIdentity,Date.now(),new Date().toISOString());changed++;
 }for(const key of existing.keys())if(!seen.has(key)){store.db.prepare('delete from jobs where key=?').run(key);changed++;}
 if(changed)store.meta('revision',Number(store.meta('revision')||0)+1);store.meta('last_scan',new Date().toISOString());store.db.exec('COMMIT');
 }catch(e){try{store.db.exec('ROLLBACK');}catch{}throw e;}finally{source.close();}
 return {changed,total:seen.size};
}
export async function processSemanticBatch({store,sourceDatabase,extractorConfig,modelIdentity,embeddings,batchSize=1000,tailAfterMs=300000,force=false,signal,onProgress=async()=>{}}){
 const count=store.db.prepare("select count(*) n,min(first_seen) oldest from jobs where status='pending'").get();
 if(!count.n||!force&&count.n<batchSize&&Date.now()-count.oldest<tailAfterMs)return {processed:0,waiting:count.n};
 const selected=store.db.prepare("select key,content_hash from jobs where status='pending' order by first_seen,key limit ?").all(batchSize);
 const source=new DatabaseSync(sourceDatabase,{readOnly:true});let jobs;
 try{const get=source.prepare('select raw,content_hash from jobs where job_key=?');jobs=selected.flatMap(r=>{const s=get.get(r.key);if(!s||s.content_hash!==r.content_hash)return [];const raw=JSON.parse(s.raw);return [{key:r.key,content_hash:r.content_hash,description:String(raw.job_description||raw['岗位描述']||'')}];});}finally{source.close();}
 const extracted=readTextcnnProfiles({database:extractorConfig.profileDatabase,identity:modelIdentity,jobs});
 const texts=[];for(const j of jobs){const p=extracted.profiles[j.key];if(p?.skills.length&&p.tasks.length)for(const f of ['skills','tasks'])texts.push(...vectorTextChunks(p[f].map(s=>s.text)));}
 const result=await embeddings.embed(texts,{signal,textType:'document',onProgress});
 let processed=0;const put=store.db.prepare('update jobs set status=?,body_hash=?,candidate_hash=?,profile=?,updated_at=? where key=? and content_hash=? and model_identity=?');
 store.db.exec('BEGIN');try{for(const j of jobs){const p=extracted.profiles[j.key];if(!p){store.db.prepare("update jobs set first_seen=? where key=? and status='pending'").run(Date.now(),j.key);continue;}put.run(p.skills.length&&p.tasks.length?'ready':'missing_fields',sha(j.description),sha(redact(j.description)),JSON.stringify(p),new Date().toISOString(),j.key,j.content_hash,modelIdentity);processed++;}
 if(processed)store.meta('revision',Number(store.meta('revision')||0)+1);store.db.exec('COMMIT');}catch(e){store.db.exec('ROLLBACK');throw e;}
 return {processed,selected:selected.length,waitingExtraction:jobs.length-processed,usage:result.usage};
}
export function remapEvidence(profile,body){
 const out={};
 for(const f of ['skills','tasks']){
  out[f]=[];
  for(const s of profile[f]||[]){
   const text=redact(s.text),start=body.indexOf(text);
   // Redacting the whole JD may remove a span inside a URL. Never retain its
   // original vector score with fabricated or silently truncated evidence.
   if(!text.trim()||start<0||!Number.isFinite(s.score)||s.score<0||s.score>1)return null;
   out[f].push({text,start,end:start+text.length,score:s.score});
  }
  if(!out[f].length)return null;
 }
 return out;
}
export async function readIndexedScores({store,rows,query,embeddings,modelIdentity,allowCompute,threshold=.36,signal,onProgress=async()=>{}}){
 const queries=['skills','tasks'].flatMap(field=>vectorTextChunks(query[field]).map(text=>({field,text}))),queryVectors=[];let usage={input:0,output:0,estimate:0,requests:0,unknown:0};
 const absent=queries.some(q=>!store.cache.get({identity:embeddings.identity,textType:'query',text:q.text}));
 if(absent&&!allowCompute)return {ready:false,status:'needs_query_embedding',message:'岗位共享索引已配置；目标技能职责查询向量尚未准备，确认准备后仅生成查询向量',ranked:[],usage};
 if(absent){const r=await embeddings.embed(queries.map(q=>q.text),{signal,textType:'query',onProgress});queryVectors.push(...r.vectors);usage=r.usage;}
 else for(const q of queries)queryVectors.push(store.cache.get({identity:embeddings.identity,textType:'query',text:q.text}).vector);
 const get=store.db.prepare('select * from jobs where key=?'),ranked=[],coverage={total:rows.length,indexed:0,empty:0,pending:0,excludedByUpperBound:0,evidenceUnavailable:0};let seen=0;
 for(const row of rows){
  signal?.throwIfAborted();const saved=get.get(row.source_key||row.key||row.id);
  if(!saved||saved.model_identity!==modelIdentity||saved.candidate_hash!==sha(row.body)||row.content_hash&&saved.content_hash!==row.content_hash||!saved.profile){coverage.pending++;continue;}
  if(saved.status==='missing_fields'){coverage.empty++;continue;}
  const p=JSON.parse(saved.profile),channels={},missingFields=new Set();
  const evidence=remapEvidence(p,row.body);
  if(!evidence){coverage.evidenceUnavailable++;continue;}
  for(const field of ['skills','tasks'])for(const text of vectorTextChunks(p[field].map(s=>s.text))){const v=store.cache.get({identity:embeddings.identity,textType:'document',text});if(!v){missingFields.add(field);break;}for(let i=0;i<queries.length;i++)if(queries[i].field===field)channels[field]=Math.max(channels[field]??-1,cosine(v.vector,queryVectors[i]));}
  if(missingFields.size){const excluded=['skills','tasks'].some(f=>!missingFields.has(f)&&Number.isFinite(channels[f])&&2*Math.max(channels[f],0)/(1+Math.max(channels[f],0))<threshold-1e-12);if(excluded)coverage.excludedByUpperBound++;else coverage.pending++;continue;}
  ranked.push({id:row.id,channels,evidence});coverage.indexed++;
  if(++seen%256===0)await yieldLoop();
 }
 const evidenceNotice=coverage.evidenceUnavailable?`；${coverage.evidenceUnavailable}条脱敏后证据不可核验，未计入疑似正例，也未判为负例`:'';
 return {ready:!coverage.pending,status:coverage.pending?'index_processing':'ready',message:(coverage.pending?`共享向量索引仍有${coverage.pending}条待处理；不是岗位数据不足，请等待批处理完成`:'已读取全库共享TextCNN技能职责向量')+evidenceNotice,ranked,coverage,usage};
}
export async function semanticRuntime(dataDir){
 const config=await semanticIndexConfig(dataDir);if(!config)return null;
 const extraction=await fullJobIndexConfig(dataDir);if(extraction?.backend!==textcnnBackend)throw Error('增量向量索引要求已配置TextCNN三字段后端');
 return {config,extraction,identity:await textcnnIdentity(extraction.modelDir),sourceDatabase:knowledgeDatabasePath(dataDir)};
}
export function bindEmbeddingIdentity(store,identity){
 if(store.meta('embedding_identity')===identity)return;
 store.db.exec('BEGIN');try{store.db.prepare("update jobs set status='pending',first_seen=?").run(Date.now());store.meta('embedding_identity',identity);store.meta('revision',Number(store.meta('revision')||0)+1);store.db.exec('COMMIT');}catch(e){store.db.exec('ROLLBACK');throw e;}
}
