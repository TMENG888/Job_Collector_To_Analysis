import {semanticRowKey,concreteSemanticVersion} from './insight-semantic-contract.mjs';
import {dictionaryHash} from './matching-skill-dictionary.mjs';
import {DatabaseSync} from 'node:sqlite';
import {fullJobIndexConfig,loadFullJobProfiles} from './matching_job_index.mjs';
import {textcnnBackend} from './job_textcnn.mjs';

const text=value=>String(value||'').normalize('NFKC').replace(/\s+/g,' ').trim();
export function createSemanticProfileSource({database,cloud,dataDir}){
 return async(role,jobs)=>{
  if((await fullJobIndexConfig(dataDir))?.backend===textcnnBackend){
   const db=new DatabaseSync(database,{readOnly:true}),current=[];
   try{db.exec('PRAGMA busy_timeout=3000; BEGIN');const read=db.prepare('SELECT content_hash,raw FROM jobs WHERE job_key=?');
    for(const job of jobs){const row=read.get(job.key);if(!row||!job.content_hash||row.content_hash!==job.content_hash)continue;const raw=JSON.parse(row.raw);current.push({...job,job_name:raw.job_name||'',description:raw.job_description||''});}
   }finally{db.close();}
   const loaded=await loadFullJobProfiles({dataDir,role,jobs:current});
   const titles=new Map(current.map(j=>[j.key,j.job_name]));
   return Object.fromEntries(Object.entries(loaded.profiles).map(([key,p])=>[key,{...p,title:titles.get(key),complete:false}]));
  }
  const doc=await cloud.profiles(role);
  if(doc.role!==role)throw Error('岗位标签与目标方向不一致');
  const labels=new Map(doc.rows.map(r=>[r.key,r])),result={},db=new DatabaseSync(database,{readOnly:true});
  try{
   const read=db.prepare('SELECT content_hash,raw FROM jobs WHERE job_key=?');
   for(const job of jobs){const source=read.get(job.key);if(!source||!job.content_hash||source.content_hash!==job.content_hash)continue;
    const raw=JSON.parse(source.raw),p=semanticProfile(raw,labels.get(semanticRowKey(raw)));if(p)result[job.key]=p;
   }
  }finally{db.close();}
  return result;
 };
}
// All consumers use the very same model labels as the two insight word clouds.
// A dictionary entry alone never establishes a requirement for an individual JD.
export function semanticProfile(job,row){
 const raw={job_name:job.job_name??job['岗位名称'],job_description:job.description??job.job_description??job['岗位描述'],industry:job.industry??job['行业']};
 if(!row||row.fit!=='include'||row.key!==semanticRowKey(raw))return null;
 const body=text(raw.job_description);let invalid=false;
 const labels=field=>(row[field]||[]).filter(tag=>{
  const valid=typeof tag.name==='string'&&tag.name.trim()&&typeof tag.quote==='string'&&text(tag.quote).length>=2&&body.includes(text(tag.quote));
  if(!valid)invalid=true;return valid;
 }).map(tag=>({...tag,name:tag.name.trim()}));
 const skills=labels('skills'),tasks=labels('tasks');
 const complete=!invalid&&row.contractVersion===concreteSemanticVersion&&row.requirements_complete===true&&Array.isArray(row.unresolved_requirements)&&row.unresolved_requirements.length===0;
 const value={version:concreteSemanticVersion,key:row.key,title:raw.job_name,skills,tasks,complete,unresolved:row.unresolved_requirements||[],source:'insight-semantic-cloud'};
 return {...value,hash:dictionaryHash(value)};
}

export function semanticRequirements(profile,compiled){
 if(!profile)return [];
 const aliases=new Map(compiled.flatMap(e=>[e.canonical,...e.aliases].map(a=>[text(a).toLowerCase(),e.canonical]))),groups=new Map();
 for(const tag of profile.skills){
  const name=aliases.get(text(tag.name).toLowerCase())||tag.name;
  const optional=typeof tag.optional==='boolean'?tag.optional:/优先|加分|非必需|非必须/.test(tag.quote);
  const key=tag.alternative_group?`choice:${tag.alternative_group}:${optional}`:`skill:${name}`;
  const prior=groups.get(key);
  if(prior){if(!prior.alternatives.includes(name))prior.alternatives.push(name);prior.optional&&=optional;continue;}
  groups.set(key,{alternatives:[name],optional,jd_evidence:tag.quote,kind:'skill',source:profile.source});
 }
 const unique=new Map();
 for(const r of groups.values()){
  r.alternatives.sort();const key=r.alternatives.join('|'),prior=unique.get(key);
  if(!prior||prior.optional&&!r.optional)unique.set(key,r);
 }
 const rows=[...unique.values()];
 return rows.filter(r=>r.optional||!rows.some(o=>o!==r&&!o.optional&&o.alternatives.length<r.alternatives.length&&o.alternatives.every(a=>r.alternatives.includes(a)))).map(r=>({...r,requirement:r.alternatives.join(' 或 '),id:dictionaryHash(r.alternatives.join('|')).slice(0,16)}));
}
