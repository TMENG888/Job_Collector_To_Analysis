import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {writeJsonAtomic} from './collector_storage.mjs';

const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const read=async file=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const clean=e=>String(e?.message||e).replace(/sk-[\w.-]+/g,'[隐藏]').slice(0,700);

// A collection membership is the scope, never a title match or an all-library fallback.
// Reading counts cannot start annotation. Preparing query vectors and training have
// separate explicit confirmations and reuse the existing guarded training service.
export function createCollectionTrainingReadiness({directory,tasks,catalog,service,queue,publication,now=()=>Date.now()}){
  const pending=new Map(),checking=new Map();let preparing=false,starting=false;
  const file=id=>path.join(directory,digest(id)+'.json');
  async function scope(id){
    const task=(await tasks()).find(t=>t.id===id&&!t.archived);
    if(!task)throw Error('采集任务不存在或已归档');
    const dataset=(await catalog()).find(d=>d.taskId===id);
    if(!dataset||!Number(dataset.expectedRows))throw Error('该采集任务尚无已入库岗位');
    const role=String(task.primaryKeyword||task.keywords?.[0]||task.label||'').trim();
    if(!role)throw Error('采集任务缺少目标岗位检索词');
    return {taskId:id,label:task.label,role,keywords:task.keywords||[role],collectionStatus:task.status,inputFile:`kb://task/${encodeURIComponent(id)}`,rows:Number(dataset.expectedRows),trainingScope:'dataset'};
  }
  async function save(id,value){await fs.mkdir(directory,{recursive:true});await writeJsonAtomic(file(id),value);return value;}
  function summarize(s,p){
    const r=p.semanticRecall,c=r?.coverage;
    return {...s,status:p.annotationReadiness?.status||r?.status||'unavailable',recallStatus:r?.status,message:p.annotationReadiness?.message||r?.message,
      checkedAt:new Date(now()).toISOString(),canStart:p.canStart===true,threshold:r?.threshold??null,
      sourceRows:p.sourceRows,usableRows:p.scopeCandidates,scored:c?.indexed??null,pending:c?.pending??null,empty:c?.empty??null,
      evidenceUnavailable:c?.evidenceUnavailable??null,excludedByUpperBound:c?.excludedByUpperBound??null,
      suspected:c||r?.ready?p.sampling?.targetCandidates??null:null,selectedSuspected:c||r?.ready?p.annotationReadiness?.suspectedPositive??null:null,
      annotationReadiness:p.annotationReadiness,coverage:c,query:r?.query,usage:r?.usage,
      versions:{scope:p.scopeRevision,schema:p.annotationSchema?.sha256,index:r?.indexRevision,extractor:r?.uieIdentity,embedding:r?.embeddingIdentity,policy:r?.policyIdentity},
      fingerprint:digest([p.scopeRevision,p.annotationSchema?.sha256,r?.indexRevision,r?.uieIdentity,r?.policyIdentity,p.sourceRows,p.scopeCandidates,p.sampling?.targetCandidates,p.annotationReadiness])};
  }
  async function inspect(id){
    if(pending.has(id))return {...await scope(id),status:'preparing_query',message:'正在准备目标技能职责与查询向量；未启动标注训练',canStart:false};
    if(checking.has(id))return checking.get(id);
    const op=(async()=>{
      const s=await scope(id);let value;
      try{value=summarize(s,await service.previewSampling(s.inputFile,s.role,500,{trainingScope:'dataset'}));}
      catch(e){value={...s,status:'needs_query',message:clean(e),suspected:null,canStart:false,checkedAt:new Date(now()).toISOString()};}
      const previous=await read(file(id));
      return save(id,{...value,preparationUsage:previous?.preparationUsage||null});
    })();checking.set(id,op);try{return await op;}finally{checking.delete(id);}
  }
  async function list(){
    const [ts,ds,q]=await Promise.all([tasks(),catalog(),queue.list()]),byId=new Map(ds.map(d=>[d.taskId,d]));
    const items=[];
    for(const t of ts.filter(t=>!t.archived&&Number(byId.get(t.id)?.expectedRows)>0)){
      const saved=await read(file(t.id)),job=q.jobs.find(j=>j.taskId===t.id&&j.trainingScope==='dataset');
      let published=null;if(job?.eligible&&publication)try{published=await publication(job.role);}catch(e){published={status:'unavailable',error:clean(e)};}
      items.push({taskId:t.id,label:t.label,role:t.primaryKeyword||t.keywords?.[0]||t.label,keywords:t.keywords||[],collectionStatus:t.status,rows:Number(byId.get(t.id).expectedRows),
        result:saved?{...saved,stale:now()-Date.parse(saved.checkedAt)>60000||saved.sourceRows!==Number(byId.get(t.id).expectedRows)}:null,
        preparing:pending.has(t.id),job:job||null,publication:published});
    }
    return {items,busy:q.busy,preparing,threshold:.36,minimumSuspected:143,minimumPositive:125};
  }
  async function prepare(id,{confirmed}={}){
    if(confirmed!==true)throw Error('请确认生成岗位技能职责及查询向量；本步骤不标注、不训练');
    const s=await scope(id);if(pending.has(id))return {status:'preparing_query',taskId:id};
    if(preparing||starting)throw Error('已有准备或训练任务执行中，请等待完成');
    preparing=true;
    try{if((await queue.list()).busy)throw Error('已有训练任务执行中，请等待完成');}catch(e){preparing=false;throw e;}
    const op=(async()=>{
      let schemaUsage=null;
      try{
        if(checking.has(id))await checking.get(id);
        const state=await service.schemas.status(s.inputFile,s.role);
        if(!state.approved?.schema?.retrieval?.skill_keywords?.length){
          const draft=await service.schemas.draft({inputFile:s.inputFile,role:s.role,shareConfirmed:true,notes:''});
          schemaUsage=draft.usage||null;
          await service.schemas.approve({inputFile:s.inputFile,role:s.role,id:draft.id,confirmed:true,approvalMode:'workflow'});
        }
        const p=await service.prepareSampling(s.inputFile,s.role,500,{trainingScope:'dataset',confirmed:true});
        await save(id,{...summarize(s,p),preparationUsage:{schema:schemaUsage,embedding:p.semanticRecall?.usage||null}});
      }catch(e){await save(id,{...s,status:'failed',message:clean(e),canStart:false,suspected:null,preparationUsage:{schema:schemaUsage,error:e.usage||null},checkedAt:new Date(now()).toISOString()});}
      finally{pending.delete(id);preparing=false;}
    })();pending.set(id,op);void op.catch(()=>{});return {status:'preparing_query',taskId:id};
  }
  async function start(id,{confirmed,fingerprint}={}){
    if(confirmed!==true)throw Error('请确认标注、训练验收及通过后的分类发布');
    if(starting||preparing)throw Error('正在提交或准备，请勿重复操作');
    starting=true;
    try{
      const jobs=(await queue.list()).jobs;
      const prior=jobs.find(j=>j.taskId===id&&j.trainingScope==='dataset'&&j.readinessFingerprint===fingerprint);
      if(prior&&prior.status!=='queued')return {job:prior,reused:true};
      const result=await inspect(id);
      if(!fingerprint||fingerprint!==result.fingerprint)throw Error('数据或检索规范已变化，请刷新数量后重新确认');
      if(!result.canStart)throw Error(result.message||'尚未达到标注准入条件');
      const job=await queue.enqueue({taskId:id,label:result.label,inputFile:result.inputFile,role:result.role,rows:result.sourceRows,trainingScope:'dataset',readinessFingerprint:fingerprint});
      if(job.status!=='queued')return {job,reused:true};
      return {job:await queue.start(job.id,{confirmed:true})};
    }finally{starting=false;}
  }
  return {list,inspect,prepare,start,async settled(){await Promise.allSettled([...pending.values()]);}};
}

export function createCollectionTrainingReadinessHandler(service){
  return async(req,res,pathname)=>{
    const base='/api/insights/collection-readiness';if(pathname!==base&&!['/inspect','/prepare','/start'].some(s=>pathname===base+s))return false;
    const json=(status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));};
    try{
      const origin=new URL('http://'+req.headers.host);
      if(!['localhost','127.0.0.1'].includes(origin.hostname)||req.headers['sec-fetch-site']==='cross-site'||req.headers.origin&&req.headers.origin!==origin.origin){json(403,{error:'仅允许当前本机控制台'});return true;}
      const url=new URL(req.url,origin);
      if(req.method==='GET'&&pathname===base)json(200,await service.list());
      else if(req.method==='GET'&&pathname===base+'/inspect')json(200,await service.inspect(url.searchParams.get('taskId')));
      else if(req.method==='POST'&&['/prepare','/start'].some(s=>pathname===base+s)){
        if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw Error('请使用JSON请求');
        let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>8192)throw Error('请求体过大');chunks.push(chunk);}
        const b=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(!b||Array.isArray(b)||Object.keys(b).some(k=>!['taskId','confirmed','fingerprint'].includes(k)))throw Error('不支持的请求参数');
        json(202,await service[pathname.endsWith('/prepare')?'prepare':'start'](b.taskId,b));
      }else json(405,{error:'不支持的请求方法'});
    }catch(e){json(400,{error:clean(e)});}return true;
  };
}
