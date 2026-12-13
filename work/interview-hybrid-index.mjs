import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {interviewHash,deduplicateInterviewCorpus} from './interview-dedup.mjs';

export const INTERVIEW_RETRIEVAL_VERSION='interview-bm25-dense-rrf-v2';
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const stop=new Set('的 了 和 与 是 在 有 我 你 他 哪些 什么 怎么 如何 请问 有没有 需要 可以 一般 面经 面试 岗位 问题'.split(' '));
const queryBoilerplate=new Set('怎样 为什么 是否 能否 请 介绍 说说 怎么样 原题 相关 你们 我们'.split(' '));
export function interviewTerms(text){
  return [...String(text||'').normalize('NFKC').toLowerCase().matchAll(/[a-z0-9][a-z0-9+#._-]*|[\p{Script=Han}]+/gu)].flatMap(([part])=>
    /^[a-z0-9]/.test(part)?[part]:[...segmenter.segment(part)].filter(s=>s.isWordLike).map(s=>s.segment)).filter(t=>!stop.has(t));
}
// Encode tokens so FTS5 preserves technical identifiers such as C++, C# and n8n.
const indexed=text=>interviewTerms(text).map(t=>'t'+Buffer.from(t).toString('hex')).join(' ');
export function interviewChunks(post){
  const text=String(post.content||''),chunks=[],boundaries=[0];
  // Keep each enumerated question with its following answer/context. A post
  // with no question structure falls back to paragraph-sized windows.
  for(const m of text.matchAll(/^\s*(?:Q\d+\s*[:：.]|\d{1,3}[.、)）]|问[:：]|[^\n]{4,160}[？?]\s*$)/gm))if(m.index>boundaries.at(-1))boundaries.push(m.index);
  boundaries.push(text.length);
  for(let i=0;i<boundaries.length-1;i++){
    let start=boundaries[i];const stop=boundaries[i+1];
    while(start<stop){let end=Math.min(stop,start+1000);if(end<stop){const split=text.lastIndexOf('\n',end);if(split>start+300)end=split+1;}
      const body=text.slice(start,end);if(body.trim())chunks.push({id:interviewHash(post.key+'\n'+start+'\n'+body),post_key:post.key,start,end,text:body,title:post.title,input:post.title+'\n'+body});start=end;
    }
  }
  return chunks;
}
function normalized(vector){
  if(!Array.isArray(vector)||vector.length<8||vector.some(x=>!Number.isFinite(x)))throw Error('面经向量无效');
  const norm=Math.hypot(...vector);if(!norm)throw Error('面经向量为空');return Float32Array.from(vector,x=>x/norm);
}
function cosine(blob,q){const v=new Float32Array(Uint8Array.from(blob).buffer);if(v.length!==q.length)throw Error('面经向量维度不一致');let score=0;for(let i=0;i<v.length;i++)score+=v[i]*q[i];return score;}
export function openInterviewIndex(directory){
  fs.mkdirSync(directory,{recursive:true});const db=new DatabaseSync(path.join(directory,'index.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000;
    CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS posts(key TEXT PRIMARY KEY,body_hash TEXT NOT NULL,source_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chunks(id TEXT PRIMARY KEY,post_key TEXT NOT NULL,start INTEGER,end INTEGER,text TEXT,title TEXT,input TEXT);
    CREATE INDEX IF NOT EXISTS chunks_post ON chunks(post_key);
    CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(id UNINDEXED,title,body);
    CREATE TABLE IF NOT EXISTS vectors(id TEXT PRIMARY KEY,identity TEXT NOT NULL,dimension INTEGER NOT NULL,vector BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS embedding_cache(key TEXT PRIMARY KEY,identity TEXT,text_type TEXT,vector_json TEXT);
    CREATE TABLE IF NOT EXISTS leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER);`);
  const getMeta=key=>db.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value;
  const setMeta=(key,value)=>db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run(key,String(value));
  const remove=key=>{db.prepare('DELETE FROM terms WHERE id IN (SELECT id FROM chunks WHERE post_key=?)').run(key);db.prepare('DELETE FROM vectors WHERE id IN (SELECT id FROM chunks WHERE post_key=?)').run(key);db.prepare('DELETE FROM chunks WHERE post_key=?').run(key);db.prepare('DELETE FROM posts WHERE key=?').run(key);};
  const cache={async get({identity,textType,text}){const key=interviewHash(identity+'\n'+textType+'\n'+text),row=db.prepare('SELECT vector_json FROM embedding_cache WHERE key=?').get(key);return row?{identity,textType,vector:JSON.parse(row.vector_json)}:null;},
    async set({identity,textType,text,vector}){db.prepare('INSERT OR REPLACE INTO embedding_cache VALUES(?,?,?,?)').run(interviewHash(identity+'\n'+textType+'\n'+text),identity,textType,JSON.stringify(vector));}};
  return {db,cache,getMeta,setMeta,close:()=>db.close(),
    sync(rawPosts,{complete=true}={}){
      const posts=deduplicateInterviewCorpus(rawPosts.filter(p=>p.content_status==='detail'));const keep=new Set(posts.map(p=>p.key));let changed=0;
      db.exec('BEGIN IMMEDIATE');try{
        for(const p of posts){const hash=interviewHash(JSON.stringify([INTERVIEW_RETRIEVAL_VERSION,p.title,p.content])),old=db.prepare('SELECT body_hash FROM posts WHERE key=?').get(p.key);
          if(old?.body_hash!==hash){remove(p.key);for(const c of interviewChunks(p)){db.prepare('INSERT INTO chunks VALUES(?,?,?,?,?,?,?)').run(c.id,c.post_key,c.start,c.end,c.text,c.title,c.input);db.prepare('INSERT INTO terms VALUES(?,?,?)').run(c.id,indexed(c.title),indexed(c.text));}changed++;}
          db.prepare('INSERT OR REPLACE INTO posts VALUES(?,?,?)').run(p.key,hash,JSON.stringify({...p,content:undefined}));
        }
        if(complete)for(const p of db.prepare('SELECT key FROM posts').all())if(!keep.has(p.key))remove(p.key);
        setMeta('version',INTERVIEW_RETRIEVAL_VERSION);setMeta('synced_at',new Date().toISOString());db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
      return {changed,posts:posts.length,chunks:db.prepare('SELECT count(*) n FROM chunks').get().n};
    },
    pending(identity,limit=40){return db.prepare('SELECT c.* FROM chunks c LEFT JOIN vectors v ON c.id=v.id AND v.identity=? WHERE v.id IS NULL ORDER BY c.post_key,c.start LIMIT ?').all(identity,limit);},
    saveVectors(rows,vectors,identity){
      if(rows.length!==vectors.length)throw Error('面经向量数量不符');const values=vectors.map(normalized);if(values.some(v=>v.length!==values[0].length))throw Error('面经向量维度不一致');
      db.exec('BEGIN IMMEDIATE');try{const dimension=getMeta('dimension:'+identity);if(dimension&&Number(dimension)!==values[0].length)throw Error('面经模型维度改变，需更新模型身份');
        for(let i=0;i<rows.length;i++)if(db.prepare('SELECT id FROM chunks WHERE id=? AND input=?').get(rows[i].id,rows[i].input))db.prepare('INSERT OR REPLACE INTO vectors VALUES(?,?,?,?)').run(rows[i].id,identity,values[i].length,Buffer.from(values[i].buffer));
        setMeta('dimension:'+identity,values[0].length);db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
    },
    status(identity){return {version:getMeta('version'),posts:db.prepare('SELECT count(*) n FROM posts').get().n,chunks:db.prepare('SELECT count(*) n FROM chunks').get().n,vectors:db.prepare('SELECT count(*) n FROM vectors v JOIN chunks c ON c.id=v.id WHERE identity=?').get(identity).n,identity,synced_at:getMeta('synced_at')};},
    retrieve({query,postKeys,vector=null,identity,limit=80}){
      const scope=JSON.stringify([...new Set(postKeys)]),rows=db.prepare('SELECT * FROM chunks WHERE post_key IN (SELECT value FROM json_each(?))').all(scope);const byId=new Map(rows.map(c=>[c.id,c]));
      const tokens=[...new Set(interviewTerms(query))].filter(t=>!queryBoilerplate.has(t)).slice(0,60),fts=tokens.map(t=>'"t'+Buffer.from(t).toString('hex')+'"').join(' OR ');
      const lexical=fts?db.prepare('SELECT terms.id,bm25(terms,0,3,1) score FROM terms JOIN chunks c ON terms.id=c.id WHERE terms MATCH ? AND c.post_key IN (SELECT value FROM json_each(?)) ORDER BY score').all(fts,scope):[];
      let dense=[];
      if(vector){const q=normalized(vector);dense=db.prepare('SELECT v.id,v.vector FROM vectors v JOIN chunks c ON c.id=v.id WHERE v.identity=? AND c.post_key IN (SELECT value FROM json_each(?))').all(identity,scope).map(r=>({id:r.id,score:cosine(r.vector,q)})).filter(r=>r.score>=0.3).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));}
      // Collapse each retrieval route by parent BEFORE its candidate limit.
      // A long post cannot consume the retrieval budget with many chunks.
      const grouped=new Map(),counts={};
      for(const [route,list] of [['bm25',lexical],['dense',dense]]){
        const parents=new Map();for(const [position,r] of list.entries()){const c=byId.get(r.id);if(!parents.has(c.post_key)){if(parents.size>=limit)continue;parents.set(c.post_key,[]);}if(parents.get(c.post_key).length<3)parents.get(c.post_key).push({...r,chunk_rank:position+1});}
        counts[route]=parents.size;let rank=0;
        for(const [key,matches] of parents){rank++;const row=grouped.get(key)||{post_key:key,rrf:0,matches:[]};row.rrf+=1/(60+rank);
          for(const r of matches){let chunk=row.matches.find(c=>c.id===r.id);if(!chunk){chunk={...byId.get(r.id)};row.matches.push(chunk);}chunk[route]={rank,chunk_rank:r.chunk_rank,score:r.score};}
          grouped.set(key,row);
        }
      }
      const chunkRrf=c=>(c.bm25?1/(60+c.bm25.chunk_rank):0)+(c.dense?1/(60+c.dense.chunk_rank):0);
      for(const row of grouped.values())row.matches.sort((a,b)=>chunkRrf(b)-chunkRrf(a));
      return {posts:[...grouped.values()].map(p=>({...p,matches:p.matches.slice(0,3)})),lexical_hits:counts.bm25,dense_hits:counts.dense};
    }
  };
}
// Rank relevance first; popularity may reorder only candidates within 5% of
// the group's leading relevance score. It cannot admit an unretrieved post.
export function rankInterviewInfluence(rows){
  const ordered=[...rows].sort((a,b)=>b.retrieval_score-a.retrieval_score||a.key.localeCompare(b.key)),result=[];
  while(ordered.length){const first=ordered.shift(),group=[first];while(ordered.length&&ordered[0].retrieval_score>=first.retrieval_score*.95)group.push(ordered.shift());group.sort((a,b)=>(b.influence?.score??0)-(a.influence?.score??0)||b.retrieval_score-a.retrieval_score||a.key.localeCompare(b.key));result.push(...group);}
  return result;
}
