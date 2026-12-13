import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {deduplicateInterviewCorpus} from './interview-dedup.mjs';
import {openInterviewIndex,rankInterviewInfluence,interviewChunks} from './interview-hybrid-index.mjs';
import {assistantUsage} from './model_usage.mjs';
import {retrieveInterviewHybrid,interviewIndexDirectory} from './interview-retrieval.mjs';
import {runInterviewIndex} from './interview-index-worker.mjs';
import {createInterviewKnowledgeStore} from './job_assistant_interviews.mjs';
import {collectNowcoderInterviews,readInterviewSnapshot} from './nowcoder_interviews.mjs';

const root='E:/Codex/work/2026-12-07-interview-hybrid-tests';
async function dir(){await fs.mkdir(root,{recursive:true});return fs.mkdtemp(path.join(root,'case-'));}
const vec=(i=0)=>Array.from({length:8},(_,j)=>i===j?1:0);
const post=(id,body,extra={})=>({id:String(id),url:'https://www.nowcoder.com/discuss/'+id,platform:'nowcoder',title:'智能体开发一面面经',role_key:'智能体/大模型应用',content_status:'detail',content:body,created_at:'2026-12-01',collected_at:'2026-12-07',metrics:{views:100,likes:5,favorites:3,comments:2},...extra});
async function corpus(dataDir,posts){const outputDir=path.join(dataDir,'task');await fs.mkdir(path.join(outputDir,'面经数据'),{recursive:true});await fs.writeFile(path.join(dataDir,'tasks.json'),JSON.stringify([{id:'t',outputDir,interviews:{roleKey:'智能体/大模型应用'}}]));await fs.writeFile(path.join(outputDir,'面经数据/nowcoder.checkpoint.json'),JSON.stringify({task_id:'t',role_key:'智能体/大模型应用',posts}));}
test('reposts deduplicate before indexing, preserve origins and keep similar experiences separate',async()=>{
  const body='1. 如何处理模型幻觉？\n'+'这是我在现场被问到的具体项目问题。'.repeat(12);
  const rows=deduplicateInterviewCorpus([post(1,body),post(2,body,{title:'转载：智能体二面',task_id:'other'}),post(3,body+'第二轮问题不同。')]);
  assert.equal(rows.length,2);assert.equal(rows[0].source_origins.length,2);assert.equal(rows[0].duplicate_count,1);
  const index=openInterviewIndex(await dir());try{index.sync(rows);assert.equal(index.status('m').posts,2);index.sync(rows);assert.equal(index.status('m').posts,2);}finally{index.close();}
});
test('BM25 preserves technical identifiers; vector retrieval finds a paraphrase; scope applies to both',async()=>{
  const index=openInterviewIndex(await dir());try{
    const posts=deduplicateInterviewCorpus([post(1,'1. C++如何管理对象生命周期？'),post(2,'1. C#如何管理对象生命周期？'),post(3,'1. 怎么让系统检索到更贴近需求的资料？'),post(4,'1. 怎样优化检索增强的召回？',{title:'其他方向面经'})]);index.sync(posts);
    const pending=index.pending('m',100);index.saveVectors(pending,pending.map(c=>c.text.includes('贴近')||c.text.includes('召回')?vec():vec(1)),'m');
    const literal=index.retrieve({query:'C++',postKeys:posts.map(p=>p.key),identity:'m'});assert.equal(literal.posts.length,1);assert.match(literal.posts[0].matches[0].text,/C\+\+/);
    const semantic=index.retrieve({query:'提升搜索质量',postKeys:posts.slice(0,3).map(p=>p.key),identity:'m',vector:vec()});assert.equal(semantic.posts.length,1);assert.match(semantic.posts[0].matches[0].text,/贴近/);assert.equal(semantic.dense_hits,1);
    assert.equal(index.retrieve({query:'C++',postKeys:[],identity:'m',vector:vec()}).posts.length,0);
  }finally{index.close();}
});
test('many chunks cannot occupy multiple post slots or accumulate relevance votes',async()=>{
 const index=openInterviewIndex(await dir());try{const posts=deduplicateInterviewCorpus([post(1,('1. SQL如何优化？\n'+'执行计划和索引。'.repeat(90)+'\n').repeat(100)),post(2,'1. SQL如何优化慢查询？')]);index.sync(posts);const r=index.retrieve({query:'SQL',postKeys:posts.map(p=>p.key),identity:'m',limit:2});assert.equal(r.posts.length,2);assert(r.posts.every(p=>p.matches.length<=3));assert(r.posts.every(p=>p.rrf<=1/61));}finally{index.close();}
});
test('popularity only reorders near-relevance groups and missing metrics remain eligible',()=>{
 const rows=[{key:'a',retrieval_score:1,influence:null},{key:'b',retrieval_score:.97,influence:{score:10}},{key:'c',retrieval_score:.6,influence:{score:100}}];assert.deepEqual(rankInterviewInfluence(rows).map(p=>p.key),['b','a','c']);
});
test('incremental indexing invalidates changed/deleted content, isolates model identity, and survives reopen',async()=>{
 const directory=await dir();let index=openInterviewIndex(directory);const a=deduplicateInterviewCorpus([post(1,'1. Redis为什么快？')]);index.sync(a);let pending=index.pending('v1');index.saveVectors(pending,pending.map(()=>vec()),'v1');assert.equal(index.pending('v1').length,0);assert.equal(index.pending('v2').length,1);index.close();
 index=openInterviewIndex(directory);try{assert.equal(index.status('v1').vectors,1);index.sync([],{complete:false});assert.equal(index.status('v1').posts,1);index.sync(deduplicateInterviewCorpus([post(1,'1. Kafka如何防止消息丢失？')]));assert.equal(index.status('v1').vectors,0);assert.equal(index.retrieve({query:'Redis',postKeys:a.map(p=>p.key),identity:'v1'}).posts.length,0);index.sync([]);assert.equal(index.status('v1').chunks,0);}finally{index.close();}
});
test('vector service failure returns explicitly degraded BM25 without retry',async()=>{
 const dataDir=await dir(),posts=deduplicateInterviewCorpus([post(1,'1. SQL如何建立索引？')]),index=openInterviewIndex(interviewIndexDirectory(dataDir));index.sync(posts);const pending=index.pending('m');index.saveVectors(pending,pending.map(()=>vec()),'m');index.close();let calls=0;
 const result=await retrieveInterviewHybrid({dataDir,corpus:posts,posts,query:'SQL',embedder:{identity:'m',embed:async()=>{calls++;throw Error('offline');}}});assert.equal(calls,1);assert.equal(result.diagnostics.mode,'bm25');assert.match(result.diagnostics.warnings.join(''),/失败/);assert.equal(result.posts.length,1);
});
test('worker backfills incrementally, retains progress on failure, and requires explicit retry',async()=>{
 const dataDir=await dir();await corpus(dataDir,[post(1,'1. SQL如何优化？\n'+'检索相关内容。'.repeat(7000))]);let calls=0;
 const embedder={identity:'test-model',embed:async texts=>{calls++;if(calls===2)throw Error('test failure');return {vectors:texts.map(()=>vec())};}};
 await assert.rejects(runInterviewIndex(dataDir,{once:true,embedder}),/test failure/);const index=openInterviewIndex(interviewIndexDirectory(dataDir));try{assert.equal(index.status('test-model').vectors,30);}finally{index.close();}
 assert.equal((await runInterviewIndex(dataDir,{once:true,embedder})).status,'blocked');const result=await runInterviewIndex(dataDir,{once:true,retry:true,embedder});assert.equal(result.vectors,result.chunks);const before=calls;await runInterviewIndex(dataDir,{once:true,embedder});assert.equal(calls,before);
});
test('store sends matched fragments and one source per post while frequency retains corpus denominator',async()=>{
 const dataDir=await dir();await corpus(dataDir,[post(1,'1. SQL如何优化？\n2. Redis如何持久化？'),post(2,'1. SQL如何优化？\n2. Kafka如何消费？')]);
 const store=createInterviewKnowledgeStore(dataDir,{retrieve:args=>retrieveInterviewHybrid({...args,embedder:{identity:'none'}})});const result=await store.search({query:'Redis',filters:{roles:['智能体/大模型应用']},strictRole:true});assert.equal(result.sources.length,1);assert.equal(result.interview_statistics.eligible_posts,2);assert.match(result.sources[0].retrieval.matches[0].quote,/Redis/);assert.equal(result.retrieval.mode,'bm25');
});
test('collector persists a single full body for reposts before checkpoint publication',async()=>{
 const outputDir=await dir(),body='1. Python如何实现协程？\n'+'这是面试官追问的具体项目经历。'.repeat(12);
 const request=async(url,options)=>({ok:true,json:async()=>url.includes('/search')?{code:0,data:{totalPage:1,total:2,records:[1,2].map(id=>({data:{contentType:250,contentData:{id:String(id),title:'智能体面经',content:'摘要'}}}))}}:{code:0,data:{id:url.endsWith('/1')?'1':'2',title:'智能体面经',content:body,createTime:1796054400000}}});
 await collectNowcoderInterviews({taskId:'t',outputDir,settings:{roleKey:'智能体/大模型应用',keywords:['智能体'],maxPosts:10},request});
 const saved=JSON.parse(await fs.readFile(path.join(outputDir,'面经数据/nowcoder.checkpoint.json'),'utf8'));assert.equal(saved.posts.length,1);assert.equal(saved.posts[0].source_origins.length,2);assert.equal(saved.posts[0].content,body);assert.equal(saved.dedup_version,'body-before-storage-v1');
 const snap=await readInterviewSnapshot({id:'t',outputDir,interviews:{roleKey:'智能体/大模型应用',keywords:['智能体'],defaultChannelVersion:1,enabled:true}},{includePosts:true});assert.equal(snap.total,1);
});
test('question boundaries preserve exact original offsets and associated answer context',()=>{
 const p=deduplicateInterviewCorpus([post(1,'这是一篇面试经历\nQ1: 怎么设计索引？\n我讨论了覆盖索引。\nQ2: 如何保证消息不丢？\n我回答了确认机制。')])[0];const chunks=interviewChunks(p);
 assert.equal(chunks.length,3);assert.match(chunks[1].text,/覆盖索引/);assert(!chunks[1].text.includes('消息'));for(const c of chunks)assert.equal(p.content.slice(c.start,c.end),c.text);
});
test('hybrid mode uses a real query vector contract; cancellation never becomes a successful fallback',async()=>{
 const dataDir=await dir(),posts=deduplicateInterviewCorpus([post(1,'1. Redis如何持久化？')]),index=openInterviewIndex(interviewIndexDirectory(dataDir));index.sync(posts);const rows=index.pending('m');index.saveVectors(rows,rows.map(()=>vec()),'m');index.close();
 const embedder={identity:'m',embed:async(texts,options)=>{assert.equal(options.textType,'query');return {vectors:[vec()],usage:{requests:0,input:0}};}};
 const r=await retrieveInterviewHybrid({dataDir,corpus:posts,posts,query:'Redis',embedder});assert.equal(r.diagnostics.mode,'hybrid');assert.equal(r.posts[0].rrf,2/61);assert(r.posts[0].matches[0].bm25&&r.posts[0].matches[0].dense);
 const controller=new AbortController();controller.abort(Error('user cancelled'));await assert.rejects(retrieveInterviewHybrid({dataDir,corpus:posts,posts,query:'Redis',signal:controller.signal,embedder:{identity:'m',embed:async()=>{controller.signal.throwIfAborted();}}}),/user cancelled/);
 assert.equal(assistantUsage({requests:[{provider:'qwen',model:'qwen3.7-text-embedding-flash',prompt_tokens:1000000,completion_tokens:0}]}).estimate,.125);
});
