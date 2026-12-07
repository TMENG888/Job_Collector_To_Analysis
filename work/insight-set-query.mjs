import {DatabaseSync} from 'node:sqlite';
import {openQueryDatabase,queryFilterSql,queryFilterGroupsSql} from './insight-query-store.mjs';

// Compare classified sets on one immutable source revision, never add counts.
export function queryPublishedSets({filename,database,targets,publications}){
 if(!Array.isArray(targets)||targets.length<2||targets.length>8||new Set(targets.map(t=>t.role)).size!==targets.length)throw Error('集合查询需要2至8个不同岗位方向');
 if(!Array.isArray(publications)||publications.length!==targets.length||publications.some((p,i)=>!p||p.role!==targets[i].role))throw Error('集合查询发布记录不完整');
 if(new Set(publications.map(p=>p.revision)).size!==1||new Set(publications.map(p=>p.rules_hash)).size!==1)throw Error('集合查询要求各方向使用同一数据版本和处理规则，请先更新发布');
 const db=openQueryDatabase(filename,{readOnly:true}),source=new DatabaseSync(database,{readOnly:true});
 try{
  db.exec('BEGIN');source.exec('PRAGMA busy_timeout=3000; BEGIN');
  const revision=source.prepare("SELECT value FROM metadata WHERE key='revision'").get()?.value;
  if(String(revision)!==String(publications[0].revision))throw Error('岗位源数据已变化，请先更新发布再计算集合');
  const sets=targets.map((target,i)=>{
   const publication=publications[i],saved=db.prepare('SELECT * FROM generations WHERE id=?').get(publication.id);
   if(!saved||saved.version!==publication.version||saved.revision!==publication.revision||saved.rules_hash!==publication.rules_hash)throw Error('集合查询发布快照已失效');
   let sql="SELECT m.job_key,m.content_hash FROM members m JOIN facts f ON f.job_key=m.job_key AND f.content_hash=m.content_hash AND f.rules_hash=? WHERE m.generation=? AND m.decision='include'";
   const args=[publication.rules_hash,publication.id];
   for(const [f,terms] of Object.entries(target.filters||{})){sql+=queryFilterSql(f,terms);args.push(...terms);}
   for(const [f,terms] of Object.entries(target.exclude_filters||{})){sql+=queryFilterSql(f,terms,{exclude:true});args.push(...terms);}
   sql+=queryFilterGroupsSql(target.filter_groups||[],args);
   const rows=db.prepare(sql+' ORDER BY m.job_key').all(...args),current=source.prepare('SELECT content_hash FROM jobs WHERE job_key=?');
   for(const row of rows)if(current.get(row.job_key)?.content_hash!==row.content_hash)throw Error('集合包含已删除或变更正文，请更新发布');
   return {role:target.role,filters:target.filters||{},exclude_filters:target.exclude_filters||{},filter_groups:target.filter_groups||[],keys:rows.map(r=>r.job_key)};
  });
  const union=[...new Set(sets.flatMap(s=>s.keys))].sort(),keysets=sets.map(s=>new Set(s.keys));
  const intersection=sets[0].keys.filter(k=>keysets.every(s=>s.has(k)));
  const pairwise=sets.flatMap((a,i)=>sets.slice(i+1).map((b,j)=>({roles:[a.role,b.role],intersection_count:a.keys.filter(k=>keysets[i+j+1].has(k)).length})));
  return {status:'ready',sets:sets.map(s=>({...s,count:s.keys.length})),intersection:{count:intersection.length,keys:intersection},union:{count:union.length,keys:union},pairwise,provenance:{revision,publications:publications.map(p=>({role:p.role,generation:p.id,classifier:p.version,rules:p.rules_hash}))},notice:'按当前岗位主记录ID计算交集与并集；相同非空JD正文已全局合并，保留来源关系。不同正文仍是不同记录，不代表招聘人数。'};
 }finally{source.close();db.close();}
}
