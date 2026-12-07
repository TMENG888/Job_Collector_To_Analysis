import fs from 'node:fs/promises';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {writeJsonAtomic} from './collector_storage.mjs';
import {dictionaryHash} from './matching-skill-dictionary.mjs';
import {semanticRequirements} from './job-semantic-profile.mjs';
export const keywordMatchingVersion='resume-bm25-skills-v1';
export const keywordCoverageVersion='jd-shared-skills-v2';
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const normalize=s=>String(s||'').normalize('NFKC');
const negative=before=>/(?:不会|未掌握|未使用|没用过|没有.{0,4}经验|未做过|没做过|未接触|不熟悉|不具备|尚未|计划学习|准备学习|想学|希望学|不要求|无需|不需要)[^，,。；;但]{0,20}$/.test(before.split(/但是|但|不过/).at(-1));
export function compileSkills(dictionary){return dictionary.entries.map(e=>({...e,patterns:[e.canonical,...e.aliases].map(alias=>{
 // Short ambiguous language names require explicit spelling; C语言/R语言 are separate entries.
 const flags=['Go','Agent'].includes(alias)?'g':'gi';
 return {alias,re:new RegExp((/^[a-z0-9]/i.test(alias)?'(?<![a-z0-9_])':'')+escape(normalize(alias)).replace(/\s+/g,'\\s+')+(/[a-z0-9]$/i.test(alias)?'(?![a-z0-9_])':''),flags)};})}));}
export function skillHits(text,compiled){
 const source=normalize(text),found=[];
 for(const e of compiled)for(const {alias,re} of e.patterns){re.lastIndex=0;for(const m of source.matchAll(re)){
  if(negative(source.slice(Math.max(0,m.index-30),m.index)))continue;
  found.push({canonical:e.canonical,alias,start:m.index,end:m.index+m[0].length,text:m[0]});
 }}
 found.sort((a,b)=>a.start-b.start||b.end-a.end);
 const out=[];for(const h of found)if(!out.some(x=>x.start<=h.start&&x.end>=h.end))out.push(h);
 return out;
}
export function extractJobSkills(description,compiled){
 const requirements=new Map();let excludedSection=false,optionalSection=false;
 for(const line of normalize(description).split(/\n+/)){
  if(/^\s*(?:[【\[]?)(?:公司简介|公司介绍|关于我们|福利待遇|薪酬福利|我们提供)/.test(line.trim())){excludedSection=true;continue;}
  if(/^\s*(?:[【\[]?)(?:岗位职责|工作职责|工作内容|任职要求|岗位要求|职位要求|技能要求|加分项|优先条件)/.test(line.trim())){excludedSection=false;optionalSection=/加分项|优先条件/.test(line);}
  if(excludedSection)continue;
  for(const sentence of line.split(/[。；;！？]|[，,](?=\s*(?:熟悉|掌握|具备|了解|有|会|能够|要求|必须))/).filter(x=>x.trim())){
   const hits=skillHits(sentence,compiled),optional=optionalSection||/优先|加分|有则更佳|非必须|非必需/.test(sentence),groups=[];
   for(const h of hits){const group=groups.at(-1),previous=group?.at(-1),gap=previous?sentence.slice(previous.end,h.start):'';
    const choice=/^(?:\s*(?:或|或者|\/|or)\s*)$/i.test(gap)||/或|\bor\b/i.test(sentence)&&/^\s*、\s*$/.test(gap)||/至少.{0,5}(?:一种|一门|一项)|任选|任一|其中之一/.test(sentence)&&/^[\s、,，/和或]*$/.test(gap);
    if(previous&&choice)group.push(h);else groups.push([h]);
   }
   for(const g of groups){const alternatives=[...new Set(g.map(x=>x.canonical))].sort(),key=alternatives.join('|'),prior=requirements.get(key);
    if(!prior||prior.optional&&!optional)requirements.set(key,{id:dictionaryHash(key).slice(0,16),requirement:alternatives.join(' 或 '),alternatives,kind:'skill',optional,jd_evidence:sentence.trim()});
   }
  }
 }
 const rows=[...requirements.values()];
 // A mandatory Python requirement already entails a broader Python-or-Java requirement.
 return rows.filter(r=>r.optional||!rows.some(other=>other!==r&&!other.optional&&other.alternatives.length<r.alternatives.length&&other.alternatives.every(a=>r.alternatives.includes(a))));
}
export function profileSkillEvidence(profile,compiled){
 const evidence=new Map();
 // Edited current fields select the skills; stale source quotations alone cannot restore deleted skills.
 for(const item of [...(profile.skills||[]),...(profile.projects||[]),...(profile.projects||[]).flatMap(p=>(p.responsibilities||[]).map(r=>({name:r.text,evidence:r.evidence}))),...(profile.business_experience||[])]){
  if(/^(?:未做过|没做过|未掌握|不会|未使用|没用过|未接触|尚未接触)(?:$|[，,。；;\s])/.test(String(item.qualification||'')))continue;
  const active=[item.name,item.responsibility].filter(Boolean).join('：'),source=normalize(item.evidence);
  const supported=new Set(skillHits(source,compiled).map(h=>h.canonical));
  // A model-normalized skill keeps its literal source spelling (e.g. a typo).
  if(item.source_name&&source.replace(/\s/g,'').includes(normalize(item.source_name).replace(/\s/g,'')))for(const h of skillHits(item.name,compiled))supported.add(h.canonical);
  for(const h of skillHits(active,compiled))if(supported.has(h.canonical))evidence.set(h.canonical,source);
 }
 return evidence;
}
const tokens=text=>{const s=normalize(text).toLowerCase(),result=s.match(/[a-z][a-z0-9_+#.\-]*|[\u4e00-\u9fff]+/g)||[];return result.flatMap(t=>/^[\u4e00-\u9fff]+$/.test(t)?t.length<2?[t]:Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2)):[t]);};
const frequencies=terms=>{const map=new Map();for(const t of terms)map.set(t,(map.get(t)||0)+1);return map;};
export async function matchKeywordJobs({jobs,profile,dictionary,semanticProfiles={},cacheFile,signal,onProgress=async()=>{}}){
 const started=performance.now(),compiled=compileSkills(dictionary),evidence=profileSkillEvidence(profile,compiled);
 let old={};if(cacheFile)try{old=JSON.parse(await fs.readFile(cacheFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw Error('岗位技能缓存读取失败，未覆盖原缓存');}
 const cache={},coverage={},docs=[],seen=new Set(),unique=[];let reused=0,extracted=0;
 for(let i=0;i<jobs.length;i++){
  signal?.throwIfAborted();const j=jobs[i],identity=JSON.stringify([j.company,j.job_name,j.city,normalize(j.description).replace(/\s/g,'')]);if(seen.has(identity))continue;seen.add(identity);unique.push(j);
  const shared=semanticProfiles[j.key],hash=dictionaryHash([keywordCoverageVersion,dictionary.hash,j.job_name,j.description,shared?.hash]),key=j.key;
  const requirements=old[key]?.hash===hash?old[key].requirements:shared?semanticRequirements(shared,compiled):extractJobSkills(j.description,compiled);
  if(old[key]?.hash===hash)reused++;else extracted++;
  cache[key]={hash,requirements};
  const items=requirements.map(r=>{const matched=r.alternatives.filter(a=>evidence.has(a));return {...r,status:matched.length?'met':'not_evidenced',resume_evidence:matched.length?evidence.get(matched[0]):'',reason:matched.length?`技能词命中：${matched.join('、')}；不代表熟练程度已核验`:'当前画像未命中该技能词；不等于本人不会'};});
  coverage[key]={version:keywordCoverageVersion,complete:true,requirementsComplete:shared?.complete===true,dictionaryHash:dictionary.hash,jdHash:hash,items,tasks:shared?.tasks||[],unresolved:shared?.unresolved||[],source:shared?'shared-semantic-labels':'legacy-keyword-preview',summary:shared?.complete?'基于技能词云同源的完整要求提取；不评价熟练度或录用概率。':'任职要求提取尚未完善，仅展示已识别项，不计算完整匹配度。'};
  const terms=tokens(j.job_name+' '+j.description);
  for(const r of requirements)for(const a of r.alternatives)terms.push('skill:'+a.toLowerCase());
  docs.push(frequencies(terms));
  if(i%100===0){await onProgress({stage:'skill_matching',done:i,total:jobs.length,reused,extracted});await new Promise(r=>setTimeout(r,0));}
 }
 const query=new Set([...tokens([...evidence.keys()].join(' ')),...[...evidence.keys()].map(a=>'skill:'+a.toLowerCase())]);
 const df=new Map(),lengths=docs.map(d=>[...d.values()].reduce((a,b)=>a+b,0));for(const d of docs)for(const t of d.keys())df.set(t,(df.get(t)||0)+1);
 const avg=lengths.reduce((a,b)=>a+b,0)/(docs.length||1)||1;
 const ranked=unique.map((j,i)=>{let score=0;for(const t of query){const tf=docs[i].get(t)||0;if(!tf)continue;const idf=Math.log(1+(docs.length-(df.get(t)||0)+.5)/((df.get(t)||0)+.5));score+=idf*tf*2.5/(tf+1.5*(.25+.75*lengths[i]/avg));}
  const main=coverage[j.key].items.filter(r=>!r.optional),matched=main.filter(r=>r.status==='met').length;
  return {...j,bm25_score:score,skill_percentage:coverage[j.key].requirementsComplete&&main.length?100*matched/main.length:null,matching_engine:keywordMatchingVersion};
 }).sort((a,b)=>(a.skill_percentage==null?1:0)-(b.skill_percentage==null?1:0)||(b.skill_percentage??0)-(a.skill_percentage??0)||b.bm25_score-a.bm25_score||String(a.key).localeCompare(String(b.key)));
 ranked.forEach((j,i)=>j.rank=i+1);
 if(cacheFile){await fs.mkdir(path.dirname(cacheFile),{recursive:true});await writeJsonAtomic(cacheFile,cache);}
 await onProgress({stage:'skill_matching_done',done:jobs.length,total:jobs.length,reused,extracted});
 return {ranked,coverage,performance:{engine:keywordMatchingVersion,source_rows:jobs.length,unique_rows:unique.length,candidates:ranked.length,reused_skill_jobs:reused,extracted_skill_jobs:extracted,dictionary_hash:dictionary.hash,dictionary_entries:dictionary.entries.length,total_seconds:(performance.now()-started)/1000,embedding_calls:0,reranker_calls:0,job_llm_calls:0,filters_before_ranking:[],bm25:{k1:1.5,b:.75},limits:'技能关键词覆盖不证明熟练度；未命中词典的要求不在分母。保留全体目标岗位，筛选后无结果仅代表该分类器快照。'}};
}
