import {createHash} from 'node:crypto';
export const interviewHash=text=>createHash('sha256').update(text).digest('hex');
const bodyKey=p=>p.content_status==='detail'&&String(p.content||'').trim().length>=120
  ?'body:'+interviewHash(p.content.replace(/\r\n?/g,'\n').replace(/[ \t]+/g,' ').trim()):'url:'+p.url;
const origin=p=>({id:p.id,url:p.url,title:p.title,task_id:p.task_id,role_key:p.role_key,query_keywords:p.query_keywords||[],created_at:p.created_at,collected_at:p.collected_at});
function origins(posts){
  const map=new Map();
  for(const p of posts)for(const s of [origin(p),...(p.source_origins||[])]){
    const key=JSON.stringify([s.url,s.task_id||'',s.role_key||'']);const old=map.get(key);
    map.set(key,{...old,...s,query_keywords:[...new Set([...(old?.query_keywords||[]),...(s.query_keywords||[])])]});
  }
  return [...map.values()];
}
// Merge only identical normalized full bodies or the same source URL. Similar
// experiences are not duplicates. Keep provenance without indexing copies.
export function deduplicateInterviewCorpus(posts){
  const urls=new Map();
  for(const p of posts){
    const old=urls.get(p.url);
    const chosen=!old||p.content_status==='detail'&&old.content_status!=='detail'||p.content_status===old.content_status&&String(p.collected_at||'')>=String(old.collected_at||'')?p:old;
    urls.set(p.url,{...chosen,source_origins:origins(old?[old,p]:[p])});
  }
  const groups=new Map();for(const p of urls.values()){const key=bodyKey(p);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(p);}
  return [...groups.entries()].map(([key,group])=>{
    group.sort((a,b)=>(Date.parse(a.created_at)||Infinity)-(Date.parse(b.created_at)||Infinity)||a.url.localeCompare(b.url));
    const source_origins=origins(group),p=group[0];
    return {...p,key:'I'+interviewHash(key).slice(0,24),source_origins,duplicate_count:new Set(source_origins.map(s=>s.url)).size-1,
      duplicate_ids:[...new Set(source_origins.map(s=>s.id).filter(id=>id&&id!==p.id))],query_keywords:[...new Set(source_origins.flatMap(s=>s.query_keywords||[]))]};
  });
}
