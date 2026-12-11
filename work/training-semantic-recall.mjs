import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {cosine,vectorTextChunks} from './resume_vector_matching.mjs';
import {createUieExtractor,validateUieProfile} from './matching_uie.mjs';
import {fullJobIndexConfig,createConfiguredJobExtractor} from './matching_job_index.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';
import {semanticRuntime,openSemanticStore,readIndexedScores} from './job_semantic_index.mjs';

export const trainingSemanticVersion='training-uie-skills-tasks-harmonic-v1';
export const semanticHash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
export const semanticEvidenceGroup=evidence=>semanticHash(['skills','tasks'].map(f=>(evidence?.[f]||[]).map(s=>s.text).join('').normalize('NFKC').replace(/\s+/g,'').toLowerCase()));
const read=async file=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const unique=values=>[...new Set((values||[]).filter(s=>typeof s==='string'&&s.trim()).map(s=>s.trim()))];

// The title/role supplies context to DeepSeek when it drafts the schema. It is
// never embedded, scored, or used to select training candidates here.
export function trainingSemanticQuery(schema){
  const query={skills:unique(schema?.retrieval?.skill_keywords),tasks:unique(schema?.retrieval?.duty_keywords)};
  if(!query.skills.length||!query.tasks.length)throw Error('岗位规范尚缺技能或职责检索描述，请先由DeepSeek补充并确认；不会改用岗位标题召回');
  return query;
}
export function combineTrainingSimilarity(skills,tasks){
  if(![skills,tasks].every(v=>Number.isFinite(v)&&v>=-1&&v<=1))throw Error('技能职责相似度无效');
  const s=Math.max(0,skills),t=Math.max(0,tasks);
  return s+t?2*s*t/(s+t):0;
}
export function validateTrainingSemanticPolicy(policy,{uieIdentity,embeddingIdentity}={}){
  if(!policy||policy.version!==trainingSemanticVersion||policy.status!=='validated'||!Number.isFinite(policy.threshold)||policy.threshold<=0||policy.threshold>1)throw Error('技能职责综合阈值尚未完成验证；不能套用标题召回的0.65');
  const v=policy.validation;
  if(!v||!Array.isArray(v.roles)||new Set(v.roles).size<3||v.selectionMetric!=='f1'||v.heldOutRoles!==true||!Number.isInteger(v.samples)||v.samples<1||!v.report||typeof v.report!=='string')throw Error('综合阈值缺少跨岗位及留出岗位F1验证记录');
  if(!policy.uieIdentity||!policy.embeddingIdentity||uieIdentity&&policy.uieIdentity!==uieIdentity||embeddingIdentity&&policy.embeddingIdentity!==embeddingIdentity)throw Error('技能职责阈值与当前UIE或向量模型版本不一致，需重新验证');
  return policy;
}
function blocked(message,status='needs_semantic_validation'){
  return {ready:false,status,message,method:trainingSemanticVersion,ranked:[],usage:{input:0,output:0,estimate:0},titleUsed:false};
}

export function createTrainingSemanticRecall({dataDir,directory=path.join(dataDir,'training_semantic_recall'),embeddings=null,uie=null,config=null,policyFile=path.join(dataDir,'training-semantic-policy.json')}={}){
  async function recall({rows,schema,allowCompute=false,signal,onProgress=async()=>{}}){
    let query,policy;
    try{query=trainingSemanticQuery(schema);policy=validateTrainingSemanticPolicy(await read(policyFile));}
    catch(e){return blocked(e.message);}
    config??=await fullJobIndexConfig(dataDir);
    if(!uie&&!config)return blocked('尚未配置本地UIE技能职责提取模型，未使用标题或关键词代替','needs_semantic_preparation');
    uie??=createConfiguredJobExtractor(config);
    // Dynamic import avoids the credentials module's supervised-service cycle.
    embeddings??=(await import('./matching_embeddings.mjs')).createMatchingEmbeddings({dataDir,directory:path.join(directory,'vectors')});
    const uieIdentity=await uie.signature();
    try{validateTrainingSemanticPolicy(policy,{uieIdentity,embeddingIdentity:embeddings.identity});}catch(e){return blocked(e.message);}
    const schemaIdentity=semanticHash(schema),policyIdentity=semanticHash(policy);
    const shared=await semanticRuntime(dataDir);
    if(shared){
      if(shared.identity!==uieIdentity)return blocked('共享TextCNN模型版本与召回模型不一致');
      let store;try{store=openSemanticStore(shared.config.directory,{readOnly:!allowCompute});}catch(e){return blocked('共享向量索引不可读取：'+e.message,'index_unavailable');}
      try{
        if(store.meta('embedding_identity')!==embeddings.identity)return blocked('共享向量索引模型版本尚未就绪','index_processing');
        const sharedEmbeddings=(await import('./matching_embeddings.mjs')).createMatchingEmbeddings({dataDir,directory:path.join(shared.config.directory,'api'),cache:store.cache});
        const result=await readIndexedScores({store,rows,query,embeddings:sharedEmbeddings,modelIdentity:uieIdentity,allowCompute,threshold:policy.threshold,signal,onProgress});
        const rowsById=new Map(rows.map(r=>[r.id,r]));
        const ranked=result.ranked.map(r=>({id:r.id,semanticRetrieval:{version:trainingSemanticVersion,schemaIdentity,sourceHash:semanticHash(rowsById.get(r.id).body),policyIdentity,uieIdentity,embeddingIdentity:embeddings.identity,threshold:policy.threshold,channels:r.channels,score:combineTrainingSimilarity(r.channels.skills,r.channels.tasks),evidence:r.evidence}}));
        ranked.sort((a,b)=>b.semanticRetrieval.score-a.semanticRetrieval.score||a.id.localeCompare(b.id));
        return {...result,ranked,method:trainingSemanticVersion,titleUsed:false,schemaIdentity,policyIdentity,uieIdentity,embeddingIdentity:embeddings.identity,threshold:policy.threshold,query,indexRevision:store.status().revision};
      }finally{store.close();}
    }
    const snapshot=semanticHash(rows.map(r=>[r.id,r.title||'',semanticHash(r.body)]));
    const cacheFile=path.join(directory,'rankings',semanticHash([snapshot,schemaIdentity,policyIdentity])+'.json');
    const saved=await read(cacheFile);
    if(saved?.snapshot===snapshot&&saved.schemaIdentity===schemaIdentity&&saved.policyIdentity===policyIdentity)return {...saved,reused:true,incurredUsage:saved.usage,usage:{input:0,output:0,estimate:0,requests:0,unknown:0}};
    if(!allowCompute)return blocked('尚未准备本轮UIE技能职责与向量结果；确认准备后才计算，不在只读预览中调用模型','needs_semantic_preparation');
    await fs.mkdir(path.dirname(cacheFile),{recursive:true});
    const lockFile=path.join(directory,'prepare.lock');
    let lock;
    try{lock=await fs.open(lockFile,'wx');}catch(error){
      if(error.code!=='EEXIST')throw error;
      const owner=await read(lockFile);let alive=true;
      if(owner?.pid)try{process.kill(owner.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;}
      if(alive)throw Error('已有技能职责索引正在准备，不重复调用向量模型');
      await fs.unlink(lockFile);lock=await fs.open(lockFile,'wx');
    }
    try{
    await lock.writeFile(JSON.stringify({pid:process.pid,snapshot}));
    // Another process may have completed between the read and the lock.
    const completed=await read(cacheFile);
    if(completed?.snapshot===snapshot&&completed.schemaIdentity===schemaIdentity&&completed.policyIdentity===policyIdentity)return {...completed,reused:true,incurredUsage:completed.usage,usage:{input:0,output:0,estimate:0,requests:0,unknown:0}};
    const extraction=await uie.extract(rows.map(r=>({key:r.id,kind:'jd',text:r.body,title:r.title||''})),{signal,isolateFailures:true,onProgress});
    const docs=[],profiles=new Map();let empty=0;
    for(const r of rows){
      const p=extraction.profiles[r.id];if(!p)continue;
      const valid=validateUieProfile(p,r.body);
      if(!valid.skills.length||!valid.tasks.length){empty++;continue;}
      profiles.set(r.id,valid);
      for(const field of ['skills','tasks'])for(const text of vectorTextChunks(valid[field].map(s=>s.text)))docs.push({id:r.id,field,text});
    }
    const queries=['skills','tasks'].flatMap(field=>vectorTextChunks(query[field]).map(text=>({field,text})));
    const q=await embeddings.embed(queries.map(r=>r.text),{signal,textType:'query',onProgress});
    const d=await embeddings.embed(docs.map(r=>r.text),{signal,textType:'document',onProgress});
    const scores=new Map();
    for(let i=0;i<docs.length;i++){
      signal?.throwIfAborted();const doc=docs[i],score=scores.get(doc.id)||{};
      for(let j=0;j<queries.length;j++)if(queries[j].field===doc.field)score[doc.field]=Math.max(score[doc.field]??-1,cosine(d.vectors[i],q.vectors[j]));
      scores.set(doc.id,score);
    }
    const ranked=rows.filter(r=>scores.has(r.id)).map(r=>{
      const channels=scores.get(r.id),p=profiles.get(r.id);
      return {id:r.id,semanticRetrieval:{version:trainingSemanticVersion,schemaIdentity,sourceHash:semanticHash(r.body),policyIdentity,uieIdentity,embeddingIdentity:embeddings.identity,threshold:policy.threshold,score:combineTrainingSimilarity(channels.skills,channels.tasks),channels,evidence:{skills:p.skills,tasks:p.tasks}}};
    }).sort((a,b)=>b.semanticRetrieval.score-a.semanticRetrieval.score||a.id.localeCompare(b.id));
    const usage=Object.fromEntries(['input','output','estimate','requests','unknown'].map(k=>[k,Number(q.usage?.[k]||0)+Number(d.usage?.[k]||0)]));
    const result={ready:true,status:'ready',method:trainingSemanticVersion,titleUsed:false,snapshot,schemaIdentity,policyIdentity,uieIdentity,embeddingIdentity:embeddings.identity,threshold:policy.threshold,query,ranked,usage,coverage:{total:rows.length,indexed:ranked.length,empty,failed:extraction.failures?.length||0},message:'已按UIE原文技能与职责综合召回；分数不是岗位归属概率'};
    await writeJsonAtomic(cacheFile,result);return result;
    }finally{await lock.close();await fs.unlink(lockFile);}
  }
  // Metadata only: never score JDs, create vectors, or call an API when
  // checking whether a saved assessment still describes the current index.
  async function identity(){
    const policy=validateTrainingSemanticPolicy(await read(policyFile));
    config??=await fullJobIndexConfig(dataDir);
    if(!uie&&!config)throw Error('尚未配置技能职责提取模型');
    uie??=createConfiguredJobExtractor(config);
    embeddings??=(await import('./matching_embeddings.mjs')).createMatchingEmbeddings({dataDir,directory:path.join(directory,'vectors')});
    const extractor=await uie.signature();
    validateTrainingSemanticPolicy(policy,{uieIdentity:extractor,embeddingIdentity:embeddings.identity});
    const shared=await semanticRuntime(dataDir);
    if(!shared||shared.identity!==extractor)throw Error('共享索引版本尚未核验');
    const store=openSemanticStore(shared.config.directory,{readOnly:true});
    try{
      if(store.meta('embedding_identity')!==embeddings.identity)throw Error('共享索引向量模型已变化');
      return {index:Number(store.meta('revision')||0),extractor,embedding:embeddings.identity,policy:semanticHash(policy),threshold:policy.threshold};
    }finally{store.close();}
  }
  return {recall,identity};
}

export function selectSemanticTrainingSamples(rows,recall,count){
  const byId=new Map(rows.map(r=>[r.id,r]));
  const ranked=(recall.ranked||[]).filter(r=>byId.has(r.id)).map(r=>({...byId.get(r.id),semanticRetrieval:r.semanticRetrieval}));
  const targetGroups=new Set();
  const targets=ranked.filter(r=>{if(r.semanticRetrieval.score<r.semanticRetrieval.threshold)return false;const key=semanticEvidenceGroup(r.semanticRetrieval.evidence);if(targetGroups.has(key))return false;targetGroups.add(key);return true;}),related=ranked.filter(r=>r.semanticRetrieval.score<r.semanticRetrieval.threshold);
  const chosen=[],seen=new Set(),add=(pool,n,stratum)=>{let added=0;for(const row of pool){if(added>=n)break;if(seen.has(row.id))continue;seen.add(row.id);chosen.push({...row,sampling:{stratum}});added++;}};
  // Random control is chosen without reading titles, roles, scores or labels.
  const random=[...rows].sort((a,b)=>semanticHash('training-random-v1:'+a.id).localeCompare(semanticHash('training-random-v1:'+b.id)));
  const enriched=new Map(ranked.map(r=>[r.id,r]));
  add(random.map(r=>enriched.get(r.id)||r),Math.floor(count*.2),'random_source');
  add(targets,Math.floor(count*.6),'semantic_target');
  add(related,Math.floor(count*.2),'semantic_related');
  add(targets,count-chosen.length,'semantic_target_overflow');
  add(related,count-chosen.length,'semantic_related_overflow');
  add(random,count-chosen.length,'random_fallback');
  return {samples:chosen.sort((a,b)=>a.id.localeCompare(b.id)),scope_candidates:rows.length,background_candidates:0,
    semanticRecall:{...recall,ranked:undefined},sampling:{version:trainingSemanticVersion,targetCandidates:targets.length,relatedCandidates:related.length,classificationByKeywords:false,titleUsed:false,warnings:[]}};
}
