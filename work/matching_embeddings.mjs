import { qwenServiceOrigin } from './qwen-service-origin.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {matchHash} from './resume_matching_contract.mjs';
import {classifierCredentials} from './insight-supervised.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';

export const embeddingModel='qwen3.7-text-embedding-flash';
export const embeddingEndpoint=qwenServiceOrigin + '/api/v1/services/embeddings/text-embedding/text-embedding';
export const embeddingInputPrice=.125;
export function validateEmbeddingResponse(payload,count){
  const rows=payload?.output?.embeddings;
  if(!Array.isArray(rows)||rows.length!==count)throw Error('向量响应数量不完整');
  const vectors=new Array(count),dimensions=rows[0]?.embedding?.length;
  if(!Number.isInteger(dimensions)||dimensions<8||dimensions>8192)throw Error('向量维度无效');
  for(const row of rows){const i=row.text_index??row.index,v=row.embedding;
    if(row.text_index!==undefined&&row.index!==undefined&&row.text_index!==row.index)throw Error('向量索引字段冲突');
    if(!Number.isInteger(i)||i<0||i>=count||vectors[i]||!Array.isArray(v)||v.length!==dimensions||v.some(x=>!Number.isFinite(x))||!v.some(x=>x!==0))throw Error('向量响应索引或数值无效');vectors[i]=v;
  }
  return vectors;
}
export function createMatchingEmbeddings({dataDir,directory,usageDirectory=path.join(directory,'usage'),credentials=classifierCredentials(dataDir),fetcher=fetch,model=embeddingModel,endpoint=embeddingEndpoint,cache=null}={}){
  const identity=matchHash(JSON.stringify([endpoint,model,'dense-v1']));
  async function embed(texts,{signal,textType='document',onProgress=async()=>{}}={}){
    if(!['document','query'].includes(textType)||!Array.isArray(texts)||texts.some(t=>typeof t!=='string'||!t.trim()||t.length>8000))throw Error('向量输入无效');
    await fs.mkdir(path.join(directory,'embeddings'),{recursive:true});
    const out=new Map(),unique=[...new Set(texts)],missing=[];
    for(const text of unique){
      const file=path.join(directory,'embeddings',matchHash(identity+'\n'+textType+'\n'+text)+'.json');
      try{const value=cache?await cache.get({identity,textType,text}):JSON.parse(await fs.readFile(file,'utf8'));if(!value)throw Object.assign(Error('Missing vector'),{code:'ENOENT'});if(value.identity!==identity||value.textType!==textType||!Array.isArray(value.vector)||value.vector.some(v=>!Number.isFinite(v))||value.vector.length<8||!value.vector.some(v=>v!==0))throw Error('向量缓存校验失败');out.set(text,value.vector);}
      catch(e){if(e.code!=='ENOENT')throw e;missing.push({text,file});}
    }
    const usage={requests:0,input:0,output:0,estimate:0,unknown:0,model,price:embeddingInputPrice,basis:'用户提供的在线向量输入单价，元/百万Token；非账单'};
    await fs.mkdir(usageDirectory,{recursive:true});
    const usageFile=path.join(usageDirectory,randomUUID()+'.json');
    const record=async()=>writeJsonAtomic(usageFile,{...usage,updatedAt:new Date().toISOString()});
    const key=missing.length?await credentials.load():null;
    for(let offset=0;offset<missing.length;offset+=10){
      signal?.throwIfAborted();const batch=missing.slice(offset,offset+10);usage.requests++;usage.inFlight=true;await record();
      let payload;
      try{
        const response=await fetcher(endpoint,{method:'POST',redirect:'error',headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify({model,input:{texts:batch.map(x=>x.text)},parameters:{text_type:textType}}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000)});
        if(!response.ok)throw Error('HTTP '+response.status);payload=await response.json();
      }catch(e){usage.unknown++;usage.inFlight=false;await record();throw Error('向量请求失败（'+(String(e.message).match(/HTTP \d+/)?.[0]||'网络或中断')+'），用量可能未知；已保存成功向量，不自动重试');}
      const tokens=payload.usage?.total_tokens;
      usage.inFlight=false;
      if(!Number.isSafeInteger(tokens)||tokens<0){usage.unknown++;await record();throw Error('向量接口未返回有效用量');}
      usage.input+=tokens;usage.estimate+=tokens*embeddingInputPrice/1e6;await record();
      let vectors;try{vectors=validateEmbeddingResponse(payload,batch.length);}catch(error){await writeJsonAtomic(usageFile.replace('.json','-validation.json'),{requests:0,input:0,estimate:0,unknown:0,error:error.message,rows:payload.output?.embeddings?.map(r=>({index:r.text_index,indexType:typeof r.text_index,dimensions:r.embedding?.length,finite:Array.isArray(r.embedding)&&r.embedding.every(Number.isFinite),nonzero:Array.isArray(r.embedding)&&r.embedding.some(v=>v!==0)}))});throw error;}
      for(let i=0;i<batch.length;i++){out.set(batch[i].text,vectors[i]);if(cache)await cache.set({identity,textType,text:batch[i].text,vector:vectors[i]});else await writeJsonAtomic(batch[i].file,{identity,textType,vector:vectors[i]});}
      await onProgress({stage:'embedding',done:Math.min(offset+10,missing.length),total:missing.length,reused:unique.length-missing.length,message:'正在生成新增检索文本向量'});
    }
    const vectors=texts.map(t=>out.get(t));if(vectors.some(v=>v.length!==vectors[0].length))throw Error('缓存与当前向量维度不一致');
    return {vectors,usage,reused:unique.length-missing.length,encoded:missing.length,identity};
  }
  return {embed,model,identity};
}

export async function embeddingUsage(directory){
  const sum={input:0,output:0,estimate:0,unknown:0,requests:0,inFlight:false};
  let files;try{files=await fs.readdir(directory);}catch(e){if(e.code==='ENOENT')return sum;throw e;}
  for(const f of files.filter(f=>f.endsWith('.json'))){const row=JSON.parse(await fs.readFile(path.join(directory,f),'utf8'));for(const k of ['input','estimate','unknown','requests']){if(!Number.isFinite(row[k])||row[k]<0)throw Error('向量用量账本无效');sum[k]+=row[k];}sum.inFlight ||= row.inFlight===true;}
  return sum;
}
