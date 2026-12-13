import path from 'node:path';
import {openInterviewIndex,INTERVIEW_RETRIEVAL_VERSION} from './interview-hybrid-index.mjs';
import {createMatchingEmbeddings} from './matching_embeddings.mjs';
import {redactPersonalInfo} from './job_decision_assistant.mjs';

export const interviewIndexDirectory=dataDir=>path.join(dataDir,'interview-retrieval');
export const interviewEmbeddingText=text=>redactPersonalInfo(text).replace(/https?:\/\/\S+/gi,'[链接]');
export function interviewEmbeddings(dataDir,index){return createMatchingEmbeddings({dataDir,directory:interviewIndexDirectory(dataDir),cache:index.cache});}
export async function retrieveInterviewHybrid({dataDir,corpus,posts,query,complete=true,embedder=null,signal}){
  const index=openInterviewIndex(interviewIndexDirectory(dataDir));
  try{
    index.sync(corpus,{complete});const embeddings=embedder||interviewEmbeddings(dataDir,index),status=index.status(embeddings.identity);
    const diagnostics={version:INTERVIEW_RETRIEVAL_VERSION,mode:'bm25',index:status,pending_vectors:status.chunks-status.vectors,warnings:[]};let vector=null;
    if(status.vectors&&posts.length&&query.trim()){
      try{const response=await embeddings.embed([interviewEmbeddingText(query)],{textType:'query',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});vector=response.vectors[0];diagnostics.usage=response.usage;diagnostics.mode='hybrid';}
      catch{signal?.throwIfAborted();diagnostics.warnings.push('查询向量生成失败，本次仅使用BM25；未自动重试。');}
    }else if(posts.length&&query.trim())diagnostics.warnings.push('面经向量索引尚未就绪，本次仅使用BM25。');
    if(diagnostics.pending_vectors)diagnostics.warnings.push('部分面经片段尚待生成向量，BM25已覆盖当前已索引正文。');
    const result=index.retrieve({query,postKeys:posts.map(p=>p.key),vector,identity:embeddings.identity});
    diagnostics.routes={bm25_posts:result.lexical_hits,vector_posts:result.dense_hits};
    return {...result,diagnostics};
  }finally{index.close();}
}
