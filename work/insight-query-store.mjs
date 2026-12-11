import {isKeywordMetric,keywordView} from './insight-keyword-presentation.mjs';
import {searchFieldKeywords,KEYWORD_SEARCH_VERSION} from './insight-keyword-search.mjs';
import {buildFieldKeywordCloud,FIELD_KEYWORD_VERSION} from '../job_collector_ui/public/insight-field-keywords.js';
import {salaryExperienceSeries,SALARY_SERIES_VERSION} from './insight-salary-series.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {processingDirectory} from './job_processing_cache.mjs';
import {PROCESSING_HASH} from './job_processing_rules.mjs';
import {queryGroups} from './insight-query-plan.mjs';
import {rolesInQuestion} from './job_assistant_roles.mjs';
import {fileURLToPath} from 'node:url';
import {consultationRoleId,consultationRoleOptions} from './consultation-role-options.mjs';
import {queryRoleCatalog} from './role-catalog-query.mjs';
import {employmentTags} from '../job_collector_ui/public/job-dimensions.js';
import {deletedJobKeys} from './job_deletion.mjs';

export function queryFilterSql(field,terms,{exclude=false}={}){
  if(!queryGroups.includes(field)||field==='none'||!Array.isArray(terms)||terms.some(v=>typeof v!=='string'))throw Error('无效筛选');
  if(!terms.length)return '';
  const placeholders=terms.map(()=>'?').join(',');
  return field==='employment_type'?` AND ${exclude?'NOT ':''}EXISTS (SELECT 1 FROM json_each(f.data,'$.employment_tags') tags WHERE tags.value IN (${placeholders}))`:` AND COALESCE(json_extract(f.data,'$.${field==='experience'?'experience_group':field}'),'未明确') ${exclude?'NOT IN':'IN'} (${placeholders})`;
}
export function queryFilterGroupsSql(filter_groups,args){
  if(!Array.isArray(filter_groups)||filter_groups.length>8)throw Error('候选筛选组合无效');
  if(!filter_groups.length)return '';
  const groups=filter_groups.map(group=>{if(!group||typeof group!=='object'||Array.isArray(group)||!Object.keys(group).length)throw Error('候选筛选分组不能为空');let clause='1=1';for(const [field,terms] of Object.entries(group)){if(!terms?.length)throw Error('候选筛选分组条件不能为空');clause+=queryFilterSql(field,terms);args.push(...terms);}return '('+clause+')';});
  return ' AND ('+groups.join(' OR ')+')';
}

export function openQueryDatabase(filename,{readOnly=false}={}){
  const db=new DatabaseSync(filename,{readOnly});db.exec('PRAGMA busy_timeout=3000');
  if(!readOnly)db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS facts(job_key TEXT,content_hash TEXT,rules_hash TEXT,data TEXT,PRIMARY KEY(job_key,content_hash,rules_hash));
    CREATE TABLE IF NOT EXISTS decisions(role TEXT,version TEXT,job_key TEXT,content_hash TEXT,decision TEXT,PRIMARY KEY(role,version,job_key,content_hash));
    CREATE TABLE IF NOT EXISTS members(generation TEXT,job_key TEXT,content_hash TEXT,decision TEXT,PRIMARY KEY(generation,job_key));
    CREATE TABLE IF NOT EXISTS generations(id TEXT PRIMARY KEY,role TEXT,version TEXT,rules_hash TEXT,revision TEXT,created TEXT,total INTEGER,included INTEGER,review INTEGER);
    CREATE TABLE IF NOT EXISTS publications(role TEXT PRIMARY KEY,generation TEXT);
    CREATE TABLE IF NOT EXISTS worker_state(id INTEGER PRIMARY KEY,data TEXT);
    CREATE TABLE IF NOT EXISTS role_preparation(role TEXT PRIMARY KEY,data TEXT);`);
  return db;
}
export const classifierIdentity=model=>`${model.version}:${model.sha256||model.artifact_sha256||''}`;
export function readPublishedCandidates({filename,database,publication,filters={},exclude_filters={},filter_groups=[]}){
  const db=openQueryDatabase(filename,{readOnly:true});let selected;
  try{
    let sql="SELECT m.job_key,m.content_hash,f.data FROM members m JOIN facts f ON f.job_key=m.job_key AND f.content_hash=m.content_hash AND f.rules_hash=? WHERE m.generation=? AND m.decision='include'";
    const args=[publication.rules_hash,publication.id];
    for(const [field,terms] of Object.entries(filters)){
      if(!queryGroups.includes(field)||field==='none'||!Array.isArray(terms))throw Error('无效候选筛选');
      if(terms.length){sql+=queryFilterSql(field,terms);args.push(...terms);}
    }
    for(const [field,terms] of Object.entries(exclude_filters)){sql+=queryFilterSql(field,terms,{exclude:true});args.push(...terms);}
    sql+=queryFilterGroupsSql(filter_groups,args);
    selected=db.prepare(sql+' ORDER BY m.job_key').all(...args);
  }finally{db.close();}
  const source=new DatabaseSync(database,{readOnly:true}),jobs=[];let changed=0;
  try{source.exec('PRAGMA busy_timeout=3000; BEGIN');
    for(let i=0;i<selected.length;i+=400){const batch=selected.slice(i,i+400),rows=new Map(source.prepare(`SELECT job_key,content_hash,raw FROM jobs WHERE job_key IN (${batch.map(()=>'?').join(',')})`).all(...batch.map(r=>r.job_key)).map(r=>[r.job_key,r]));
      for(const r of batch){const current=rows.get(r.job_key);if(!current||current.content_hash!==r.content_hash){changed++;continue;}
        const raw=JSON.parse(current.raw),facts=JSON.parse(r.data);
        jobs.push({...facts,key:r.job_key,content_hash:r.content_hash,job_id:raw.job_id,job_name:raw.job_name||'',description:raw.job_description||'',company:raw.company_name||raw.company||facts.company||'',salary_raw:raw.salary||raw.job_salary||'',url:raw.job_url||raw.url||'',education_raw:raw.education||'',experience_raw:raw.experience||''});
      }
    }
  }finally{source.close();}
  return {jobs,publication,changed,classified_count:selected.length};
}
const quantile=(a,p)=>{const n=(a.length-1)*p,i=Math.floor(n);return a[i]+(a[Math.ceil(n)]-a[i])*(n-i);};
export function summarizeQuery(rows,q,publication){
  const salary=rows.filter(r=>r.salaryUsable&&Number.isFinite(r.salary)).map(r=>r.salary).sort((a,b)=>a-b),n=salary.length;
  const stats={count:rows.length,salary_count:n,converted_count:rows.filter(r=>r.salaryUsable&&r.converted).length,mean:n?salary.reduce((a,b)=>a+b,0)/n:null,p25:n>=5?quantile(salary,.25):null,median:n>=5?quantile(salary,.5):null,p75:n>=5?quantile(salary,.75):null};
  const groups=new Map();
  const companies=new Map();
  for(const row of rows){let company=String(row.company||'').trim();if(/^(?:未明确|未知|保密|公司保密|匿名公司|--|-)?$/.test(company))company='';if(company){const key=company.replace(/\s+/g,'').toLowerCase();if(!companies.has(key))companies.set(key,company);company=companies.get(key);}
    const values=['skills','tasks'].includes(q.metric)?row[q.metric]||[]:q.metric==='companies'?(company?[company]:[]):['salary','count'].includes(q.metric)?[]:q.group==='employment_type'?employmentTags(row):[row[q.group==='experience'?'experience_group':q.group]||row[q.group]||'未明确'];for(const name of new Set(values)){groups.set(name,(groups.get(name)||0)+1);}}
  const items=[...groups].map(([name,count])=>{
    if(q.metric!=='distribution'||q.group!=='province')return {name,count};
    const selected=rows.filter(r=>r.province===name),salaries=selected.filter(r=>r.salaryUsable&&Number.isFinite(r.salary)).map(r=>r.salary).sort((a,b)=>a-b),education=new Map();
    for(const row of selected)education.set(row.education,(education.get(row.education)||0)+1);
    const top=Math.max(0,...education.values()),n=salaries.length;
    return {name,count,salary_count:n,average_salary_k:n?salaries.reduce((a,b)=>a+b,0)/n:null,p25_salary_k:n>=5?quantile(salaries,.25):null,median_salary_k:n>=5?quantile(salaries,.5):null,p75_salary_k:n>=5?quantile(salaries,.75):null,converted_daily_count:selected.filter(r=>r.salaryUsable&&r.converted).length,top_education:[...education].filter(([,v])=>v===top).map(([k])=>k),top_education_count:top};
  });
  const semantic=['skills','tasks'].includes(q.metric);
  if(semantic){stats.tagged_count=rows.filter(r=>r.semantic_labeled).length;stats.untagged_count=rows.length-stats.tagged_count;}
  const limit=q.metric==='companies'?10:semantic?30:40;
  const cloud=semantic?buildFieldKeywordCloud(rows,q.metric,{limit,includeCatalog:true}):null;
  const keywordResult=cloud?searchFieldKeywords(cloud.catalog,q.keyword_search||{limit:60}):null;
  const ranked=cloud?((q.keyword_search?.terms?.length||q.keyword_search?.categories?.length)?keywordResult.items.slice(0,30):cloud.items):items.sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh-CN')).slice(0,limit);
  if(cloud){stats.keyword_document_count=cloud.keyword_document_count;stats.keyword_document_total=cloud.document_count;}
  return {id:q.id,...(q.requested_role?{requested_role:q.requested_role}:{}),question:q.question,metric:q.metric,...(isKeywordMetric(q)?{keyword_view:keywordView(q),...(q.keyword_search?{keyword_search:q.keyword_search}:{}),...(q.keyword_chart_requested!==undefined?{keyword_chart_requested:q.keyword_chart_requested}:{}),keyword_result:keywordResult}:{}),group:q.group,filters:q.filters,...(q.exclude_filters?{exclude_filters:q.exclude_filters}:{}),role:publication.role,statistics:stats,items:ranked,...(q.metric==='salary'?{salary_axis:q.salary_axis||'roles',salary_experience:salaryExperienceSeries(rows)}:{}),...(q.filter_groups?{filter_groups:q.filter_groups}:{}),provenance:{generation:publication.id,classifier:publication.version,rules:publication.rules_hash,revision:publication.revision,prepared_at:publication.created,...(q.metric==='salary'?{salary_series_version:SALARY_SERIES_VERSION}:{}),...(semantic?{keyword_version:FIELD_KEYWORD_VERSION,keyword_search_version:KEYWORD_SEARCH_VERSION}:{})},notice:(semantic?'关键词由字段原文提取；同一岗位同一标准词只计一次。频次表示提及，不代表每条都为必需技能；任选、优先等条件以引文为准。':'')+'同平台岗位ID去重；跨平台疑似同岗可能重复。岗位数量不等于招聘人数。日薪按21.75天折算；薪资为招聘区间中点。'};
}
export function createInsightQueryStore({dataDir,database,catalog,models,semanticProfiles=async()=>({}),pollMs=60000,readOnly=false}){
  const filename=path.join(processingDirectory(dataDir),'role-query.sqlite');if(!readOnly)fs.mkdirSync(path.dirname(filename),{recursive:true});openQueryDatabase(filename,{readOnly}).close();
  let child=null,closed=false,timer=null,lastError=null,starting=false;
  async function specs(){const [c,m]=await Promise.all([catalog(),models()]);return c.roles.filter(r=>r.status==='ready').map(r=>m.find(s=>s.role===r.role)||{role:r.role,version:r.version});}
  async function roleOptions(){const value=await catalog();if(!Array.isArray(value?.roles))throw Error('分类器目录暂不可读取');return consultationRoleOptions(value);}
  async function refresh(priority){
    if(readOnly)return false;
    if(closed||child||starting)return false;starting=true;
    try{
    const list=await specs();list.sort((a,b)=>Number(b.role===priority)-Number(a.role===priority));
    if(!list.length)return false;
    let hadoop=false;try{hadoop=JSON.parse(fs.readFileSync(path.join(dataDir,'knowledge-storage.json'),'utf8')).warehouse==='hdfs-spark';}catch(error){if(error.code!=='ENOENT')throw error;}
    child=spawn(process.execPath,[fileURLToPath(new URL('./insight-query-worker.mjs',import.meta.url))],{windowsHide:true,stdio:['pipe','ignore','pipe'],env:process.env});
    let error='';child.stderr.on('data',data=>{error=(error+data).slice(-3000);});child.on('error',e=>{lastError=e.message;});child.on('close',code=>{if(code){lastError=error.slice(-700);console.error('[insight-query-worker-failed]',JSON.stringify({at:new Date().toISOString(),code,message:lastError}));}else lastError=null;child=null;});
    child.stdin.end(JSON.stringify({filename,database,models:list,hadoop}));return true;
    }finally{starting=false;}
  }
  function publication(role,version){const db=openQueryDatabase(filename,{readOnly:true});try{return db.prepare('SELECT g.* FROM publications p JOIN generations g ON g.id=p.generation WHERE p.role=? AND g.version=? AND g.rules_hash=?').get(role,version,PROCESSING_HASH)||null;}finally{db.close();}}
  function preparation(role){const db=openQueryDatabase(filename,{readOnly:true});try{return JSON.parse(db.prepare('SELECT data FROM role_preparation WHERE role=?').get(role)?.data||'null');}finally{db.close();}}
  async function readiness(plan,{schedule=true}={}){
    const list=await specs(),model=list.find(s=>s.role===plan.role),available=list.map(s=>s.role);
    if((plan.queries||[]).some(q=>Object.hasOwn(q,'role_id')&&(q.role_id===null||q.role_id!==consultationRoleId(q.role))))return {status:'classifier_missing',available};
    if(!model)return {status:'classifier_missing',available};
    // Resolve actual bundled checksum as well as trained artifact checksum.
    const version=await identity(model),published=publication(plan.role,version),saved=preparation(plan.role);
    const progress=saved?.version===version?saved:null;
    if(!published){if(schedule)void refresh(plan.role).catch(e=>{lastError=e.message;});return {status:progress?.status==='failed'?'preparation_failed':'preparing',available,version,preparation:progress,error:progress?.error||lastError};}
    return {status:'ready',available,publication:published,preparation:progress,updating:!!child&&['preparing_data','classifying'].includes(progress?.status)};
  }
  async function identity(model){if(model.file)return classifierIdentity(model);const {roleClassifier}=await import('./role-classifier-registry.mjs');return classifierIdentity(roleClassifier(model.role).metadata);}
  async function matchingCandidates(target){const ready=await readiness({role:target.role,queries:[]},{schedule:false});return ready.status==='ready'?{...ready,...readPublishedCandidates({filename,database,publication:ready.publication,filters:target.filters,exclude_filters:target.exclude_filters||{},filter_groups:target.filter_groups||[]})}:ready;}
  async function querySets(targets){
    if(!Array.isArray(targets)||targets.length<2||targets.length>8)throw Error('集合查询需要2至8个岗位方向');
    const states=await Promise.all(targets.map(t=>readiness({role:t.role},{schedule:false})));
    if(states.some(s=>s.status!=='ready'))return {status:'unavailable',directions:states.map((s,i)=>({role:targets[i].role,status:s.status}))};
    const {queryPublishedSets}=await import('./insight-set-query.mjs');
    return queryPublishedSets({filename,database,targets,publications:states.map(s=>s.publication)});
  }
  async function queryCatalog(query){return queryRoleCatalog(query,{catalog,readiness,countJobs:publication=>{
    const db=openQueryDatabase(filename,{readOnly:true});try{
      if(!db.prepare('SELECT 1 FROM generations WHERE id=? AND version=? AND rules_hash=?').get(publication.id,publication.version,publication.rules_hash))throw Error('发布快照已不可读取');
      const n=db.prepare("SELECT COUNT(*) AS n FROM members WHERE generation=? AND decision='include'").get(publication.id).n;
      if(n!==publication.included)throw Error('发布快照数量校验不一致');return n;
    }finally{db.close();}
  }});}
  async function query(plan,published){
    if(!published||plan.queries.some(q=>(q.role||plan.role)!==published.role))throw Error('查询岗位与已发布数据不一致');
    const db=openQueryDatabase(filename,{readOnly:true});
    let selected;
    try{db.exec('BEGIN');selected=plan.queries.map(q=>{
      if(!queryGroups.includes(q.group))throw Error('无效分组');
      const values=[published.id,published.rules_hash];let sql='SELECT f.data,m.job_key,m.content_hash FROM members m JOIN facts f ON f.job_key=m.job_key AND f.content_hash=m.content_hash AND f.rules_hash=? WHERE m.generation=? AND m.decision=\'include\'';
      values.splice(0,2,published.rules_hash,published.id);
      for(const [field,terms] of Object.entries(q.filters)){sql+=queryFilterSql(field,terms);values.push(...terms);}
      for(const [field,terms] of Object.entries(q.exclude_filters||{})){sql+=queryFilterSql(field,terms,{exclude:true});values.push(...terms);}
      sql+=queryFilterGroupsSql(q.filter_groups||[],values);
      return {q,rows:db.prepare(sql).all(...values).map(r=>({...JSON.parse(r.data),key:r.job_key,content_hash:r.content_hash}))};
    });}finally{db.close();}
    const deleted=deletedJobKeys(database);
    for(const section of selected)section.rows=section.rows.filter(r=>!deleted.has(r.key));
    const requested=selected.filter(({q})=>['skills','tasks'].includes(q.metric)).flatMap(s=>s.rows);
    const profiles=requested.length?await semanticProfiles(plan.role,[...new Map(requested.map(r=>[r.key,r])).values()]):{};
    return selected.map(({q,rows})=>summarizeQuery(rows.map(r=>{const p=profiles[r.key];return {...r,skills:p?.skills.map(t=>t.name)||[],tasks:p?.tasks.map(t=>t.name)||[],semantic_labeled:!!p,semantic_evidence:p};}),q,published));
  }
  function start(){timer=setInterval(()=>{void refresh().catch(e=>{lastError=e.message;});},pollMs);timer.unref();void refresh().catch(e=>{lastError=e.message;});}
  return {filename,roleOptions,readiness,matchingCandidates,queryCatalog,querySets,query,refresh,start,async resolveRole(role){const list=await specs();if(list.some(s=>s.role===role))return role;const candidates=rolesInQuestion(role).filter(r=>list.some(s=>s.role===r));if(candidates[0]==='智能体/大模型应用'&&!/^(?:AI应用|智能体|Agent|AI.?Agent|大模型应用|LLM)(?:开发|应用开发|工程师|开发工程师|岗位|方向)?$/i.test(role.trim()))return role;return candidates.length===1?candidates[0]:role;},status:()=>({running:!!child,error:lastError}),close(){closed=true;clearInterval(timer);child?.kill();}};
}

