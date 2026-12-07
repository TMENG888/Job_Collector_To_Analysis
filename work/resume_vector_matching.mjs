import {profileMatchingText} from './resume_matching_memory.mjs';
import {matchHash} from './resume_matching_contract.mjs';
import {skillRecallFragments,skillScopeVersion} from './matching_skill_scope.mjs';

export const vectorMatchingVersion='resume-dual-evidence-v1';
export const personalMatchingPolicyVersion='skills-eligibility-v1';
const unique=values=>[...new Set(values.filter(s=>typeof s==='string'&&s.trim()).map(s=>s.trim()))];

export function personalRetrievalTexts(profile){
  // Only current assertions are used: old evidence can contain a retracted responsibility.
  return {
    skills:unique((profile.skills||[]).filter(s=>s.evidence).map(s=>[s.name,s.qualification].filter(Boolean).join('：'))),
    tasks:unique([...(profile.projects||[]).filter(p=>p.evidence).map(p=>p.responsibility),...(profile.business_experience||[]).filter(b=>b.evidence).map(b=>b.name)]),
    ...(profile.qualifications?{qualifications:unique(profile.qualifications.filter(q=>q.evidence).map(q=>q.text))}:{})
  };
}

export function jdRetrievalTexts(job,profile){
  if(!profile)return {skills:[],tasks:[]};
  // Names used by word clouds may be normalized. Retrieval uses source quotations only.
  const normalized=s=>String(s||'').normalize('NFKC').replace(/\s+/g,' ').trim();
  const body=normalized(job.description);
  const quotes=field=>unique((profile[field]||[]).map(t=>t.quote).filter(q=>q&&body.includes(normalized(q))));
  return {skills:quotes('skills'),tasks:quotes('tasks'),...(profile.qualifications?{qualifications:unique(profile.qualifications.map(s=>s.quote||s.text).filter(q=>q&&body.includes(normalized(q))))}:{})};
}

export function cosine(a,b){
  if(!Array.isArray(a)||!Array.isArray(b)||!a.length||a.length!==b.length)throw Error('检索向量维度不一致');
  let dot=0,aa=0,bb=0;for(let i=0;i<a.length;i++){if(!Number.isFinite(a[i])||!Number.isFinite(b[i]))throw Error('检索向量数值无效');dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];}
  if(!aa||!bb)throw Error('检索向量不能为零');return Math.max(-1,Math.min(1,dot/Math.sqrt(aa*bb)));
}

export function vectorTextChunks(texts){
  const out=[];let chunk='';
  for(const text of texts){
    for(let i=0;i<text.length;i+=3500){const part=text.slice(i,i+3500);if(chunk.length+part.length+1>4000){out.push(chunk);chunk='';}chunk+=(chunk?'\n':'')+part;}
  }
  if(chunk)out.push(chunk);return out;
}

export async function matchVectorJobs({jobs,profile,semanticProfiles={},embeddings,signal,onProgress=async()=>{},perChannel=24,allowQualifications=true}){
  if(!Number.isInteger(perChannel)||perChannel<1||perChannel>100)throw Error('召回数量无效');
  if(new Set(jobs.map(j=>j.key)).size!==jobs.length)throw Error('岗位ID重复');
  const personal=personalRetrievalTexts(profile),documents=[],queries=[],indexed=new Set();
  const extractedByKey=new Map(jobs.map(j=>[j.key,jdRetrievalTexts(j,semanticProfiles[j.key])]));
  personal.skills=skillRecallFragments(personal.skills);
  for(const extracted of extractedByKey.values())extracted.skills=skillRecallFragments(extracted.skills);
  const channelPolicy={version:personalMatchingPolicyVersion,mode:'skills',channels:['skills'],reason:'eligibility_verified_separately',candidates:jobs.length,rows:Object.fromEntries(jobs.map(j=>[j.key,{mode:'skills',channels:['skills']}]))};
  const activeChannels=channelPolicy.channels,channelCounts=Object.fromEntries(activeChannels.map(f=>[f,0]));
  for(const channel of activeChannels)for(const text of vectorTextChunks(personal[channel]||[]))queries.push({channel,text});
  if(!queries.length)throw Error('当前画像没有可检索的技能证据，请先补充技能；不使用职责或经历代替');
  for(const job of jobs){
    const extracted=extractedByKey.get(job.key);
    for(const channel of channelPolicy.rows[job.key].channels){const pieces=vectorTextChunks(extracted[channel]||[]);if(pieces.length){indexed.add(job.key);channelCounts[channel]++;}for(const text of pieces)documents.push({key:job.key,channel,text});}
  }
  if(!documents.length)throw Error('该方向尚无可用于匹配的技能原文；请补齐技能提取，不使用职责或经历代替');
  signal?.throwIfAborted();
  const docs=await embeddings.embed(documents.map(d=>d.text),{signal,textType:'document',onProgress});
  const query=await embeddings.embed(queries.map(d=>d.text),{signal,textType:'query',onProgress});
  const scores=Object.fromEntries(activeChannels.map(f=>[f,new Map()]));
  for(let i=0;i<documents.length;i++){
    signal?.throwIfAborted();const d=documents[i];
    for(let q=0;q<queries.length;q++)if(queries[q].channel===d.channel){const value=cosine(docs.vectors[i],query.vectors[q]);scores[d.channel].set(d.key,Math.max(scores[d.channel].get(d.key)??-Infinity,value));}
  }
  const union=new Map();
  for(const channel of activeChannels){
    const sorted=[...scores[channel]].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,perChannel);
    for(let i=0;i<sorted.length;i++){const [key,similarity]=sorted[i],row=union.get(key)||{key,score:0,channels:{}};row.score+=1/(60+i+1);row.channels[channel]={rank:i+1,similarity};union.set(key,row);}
  }
  const byKey=new Map(jobs.map(j=>[j.key,j]));
  const fused=[...union.values()].map(r=>({...r,normalized:r.channels.skills.similarity}));
  const ranked=fused.sort((a,b)=>b.normalized-a.normalized||a.key.localeCompare(b.key)).map((r,i)=>({...byKey.get(r.key),rank:i+1,retrieval:{version:vectorMatchingVersion,policy:personalMatchingPolicyVersion,channel_policy:channelPolicy.version,mode:'skills',available_channels:['skills'],score:r.normalized,normalized_score:r.normalized,raw_score:r.normalized,score_kind:'skill-cosine',channels:r.channels,probability:false}}));
  const usage={requests:docs.usage.requests+query.usage.requests,input:docs.usage.input+query.usage.input,output:0,estimate:docs.usage.estimate+query.usage.estimate,unknown:docs.usage.unknown+query.usage.unknown,model:embeddings.model};
  return {ranked,usage,performance:{engine:vectorMatchingVersion,matching_policy:personalMatchingPolicyVersion,skill_projection:skillScopeVersion,channel_policy:channelPolicy,source_rows:jobs.length,indexed_rows:indexed.size,unindexed_rows:jobs.length-indexed.size,channel_rows:channelCounts,candidate_rows:ranked.length,encoded_texts:docs.encoded+query.encoded,reused_texts:docs.reused+query.reused,embedding_model:embeddings.model,profile_hash:matchHash(JSON.stringify(personal.skills)),extraction_source:'classifier-training-semantic-quotes',normalization:'source-preserving-skill-clauses'}};
}
