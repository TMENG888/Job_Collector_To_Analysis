import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {writeJsonAtomic} from './collector_storage.mjs';
import {trainingKeywords,CLASSIFIER_SAMPLE_COUNT} from './insight-sampling.mjs';
import {assessmentPatch,preparationStatuses} from './training-assessment-sync.mjs';

const running=new Set(['drafting','retrieving','labeling','training','cancelling']);
const finished=new Set(['completed','rejected','needs_samples','needs_validation','awaiting_confirmation','failed','cancelled','interrupted']);
const read=async file=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {version:1,jobs:[]};throw e;}};
const clean=e=>String(e?.message||e).replace(/sk-[\w.-]+/g,'[密钥隐藏]').slice(0,500);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const schemaRetryable=job=>!job.runId&&(job.failurePhase==='drafting'||/^DeepSeek返回非JSON/.test(job.message||''));
const preparationRetryable=job=>!job.runId&&preparationStatuses.includes(job.status);
const sumUsage=(a={},b={})=>({input:Number(a.input||0)+Number(b.input||0),output:Number(a.output||0)+Number(b.output||0),estimate:Number(a.estimate||0)+Number(b.estimate||0),unknown:Number(a.unknown||0)+Number(b.unknown||0)});

// Collection creates durable work only. A separate confirmed start owns all
// model calls; neither startup nor polling can start/retry a paid operation.
export function createInsightTrainingQueue({directory,service,pollMs=1000,now=()=>new Date().toISOString(),isRetired=()=>false,readAssessment=null,onQualified=async()=>{}}){
  const file=path.join(directory,'state.json'),preparationControllers=new Map();let state,init,serial=Promise.resolve(),active=null;
  const persist=async()=>{await fs.mkdir(directory,{recursive:true});await writeJsonAtomic(file,state);};
  const ready=()=>init??=(async()=>{state=await read(file);if(state.version!==1||!Array.isArray(state.jobs))throw Error('训练队列不可读取');let changed=false;for(const job of state.jobs)if(running.has(job.status)){job.status='interrupted';job.message='服务已重启，不自动付费续跑；已保存的训练记录可查看';job.updatedAt=now();changed=true;}if(changed)await persist();})();
  const mutate=fn=>{const op=serial.then(async()=>{await ready();const result=await fn();await persist();return structuredClone(result);});serial=op.catch(()=>{});return op;};
  const find=id=>{const job=state.jobs.find(j=>j.id===id);if(!job)throw Error('训练任务不存在');return job;};
  const update=(id,patch)=>mutate(()=>Object.assign(find(id),patch,{updatedAt:now()}));
  async function synchronizeAssessments(){
    if(!readAssessment)return;
    const op=serial.then(async()=>{
      await ready();let changed=false;
      for(const job of state.jobs){
        if(!preparationRetryable(job)||isRetired(job.role,job.createdAt)||job.inputFile!=='kb://all'||job.trainingScope!=='all')continue;
        let assessment;try{assessment=await readAssessment(job.role);}catch{assessment=null;}
        const patch=assessmentPatch(job,assessment);
        if(patch){Object.assign(job,patch,{updatedAt:now()});changed=true;}
      }
      if(changed)await persist();
    });
    serial=op.catch(()=>{});await op;
  }
  async function execute(id,resuming=false){
    const preparationController=new AbortController();preparationControllers.set(id,preparationController);
    try{
      let job=find(id);
      const check=()=>{if(find(id).cancelRequested)throw Error('queue_cancelled');};
      if(!(await service.credentials.status()).configured)throw Error('请先配置Qwen标注密钥');
      let run;
      if(resuming){check();run=await service.resume(job.runId,{confirmed:true});}
      else{
      const scope={inputFile:job.inputFile,role:job.role},schemaState=await service.schemas.status(scope.inputFile,scope.role);
      check();
      const notes=job.keywords?'用户输入的岗位检索关键词：'+job.keywords:'';
      if(!schemaState.approved?.schema?.retrieval?.skill_keywords?.length||notes&&schemaState.approved.notes!==notes){
        if(!schemaState.model?.configured)throw Error('请先配置DeepSeek规范起草模型');
        await update(id,{status:'drafting',message:'DeepSeek生成目标岗位的技能、职责与分类边界'});
        const draft=await service.schemas.draft({...scope,shareConfirmed:true,notes,budget:job.schemaBudget});
        check();
        const approved=await service.schemas.approve({...scope,id:draft.id,confirmed:true,approvalMode:'workflow'});
        const schemaUsage=sumUsage(job.schemaUsage||{},draft.usage||{});
        await update(id,{schemaId:approved.id,schemaEstimate:schemaUsage.estimate,schemaUsage,schemaAdoption:'workflow'});
      }else await update(id,{schemaId:schemaState.approved.id,schemaAdoption:'existing'});
      check();
      await update(id,{status:'retrieving',message:'核验已保存的固定样本；断点缺失或版本变化时重新选样'});
      const preview=await (service.prepareSampling||service.previewSampling).call(service,scope.inputFile,scope.role,job.sampleCount,{trainingScope:job.trainingScope||'all',keywords:job.keywords||'',confirmed:true,signal:preparationController.signal});
      await update(id,{retrieval:preview.sampling?.retrieval,library:preview.sampling?.library,sampling:preview.sampling,samplingCheckpoint:preview.samplingCheckpoint,annotationReadiness:preview.annotationReadiness,semanticRecall:preview.semanticRecall,semanticUsage:sumUsage(job.semanticUsage,preview.semanticRecall?.usage)});
      if(!preview.canStart){await update(id,{status:['needs_semantic_validation','needs_semantic_preparation','needs_query_embedding','index_processing','index_unavailable'].includes(preview.annotationReadiness?.status)?'needs_validation':'needs_samples',message:preview.annotationReadiness?.message||'可用去重样本不足500条或疑似正例不足143条，保留任务和已起草规范，不继续标注付费'});return;}
      check();
      run=await service.start({...scope,sampleCount:job.sampleCount,jointAnnotations:false,trainingScope:job.trainingScope||'all',trainingKeywords:job.keywords||'',budget:job.labelBudget});
      }
      await update(id,{status:'labeling',runId:run.id,message:'Qwen岗位分类标注，随后训练与隔离评测'});
      const deadline=Date.now()+2*60*60*1000;
      while(Date.now()<deadline){
        const current=await service.run(run.id);if(!current)throw Error('训练运行记录丢失，停止追踪，不重新付费启动');
        if(current.settling&&!['preparing','labeling','training'].includes(current.status)){await delay(pollMs);continue;}
        if(['preparing','labeling','training'].includes(current.status)){
          if(find(id).cancelRequested)await service.cancelRun(run.id);
          await update(id,{status:find(id).cancelRequested?'cancelling':current.status==='training'?'training':'labeling',progress:current.status==='training'?null:{done:current.labeled||0,total:current.sampled||job.sampleCount,phase:'标注'},message:current.message,labelEstimate:current.costEstimate||0,labelUsage:{input:current.promptTokens||0,output:current.completionTokens||0,estimate:current.costEstimate||0,unknown:current.unknownUsageRequests||0}});
          await delay(pollMs);continue;
        }
        const status=current.status==='completed'?(current.eligible?'completed':'rejected'):finished.has(current.status)?current.status:'failed';
        await update(id,{status,progress:null,message:status==='completed'?'分类器训练完成，等待岗位数据准备':status==='rejected'?'分类器未通过验收，保留标签和评测；不用于正式筛选':current.message,labelEstimate:current.costEstimate||0,labelUsage:{input:current.promptTokens||0,output:current.completionTokens||0,estimate:current.costEstimate||0,unknown:current.unknownUsageRequests||0},eligible:current.eligible===true});
        if(status==='completed')try{await onQualified(job.role);}catch(error){await update(id,{dataPreparationError:clean(error)});}
        return;
      }
      throw Error('追踪已超过2小时，请核对训练记录；不自动重发模型请求');
    }catch(error){
      const job=find(id),failurePhase=job.status;if(job.status==='drafting'){const schema=await service.schemas.status(job.inputFile,job.role).catch(()=>null),usage=error.usage||schema?.lastAttempt?.usage;if(usage){const schemaUsage=sumUsage(job.schemaUsage||{},usage);await update(id,{schemaUsage,schemaEstimate:schemaUsage.estimate});}}
      await update(id,{failurePhase,status:find(id).cancelRequested?'cancelled':'failed',message:find(id).cancelRequested?'已停止后续步骤；在途请求费用需核对':clean(error)});}
    finally{preparationControllers.delete(id);active=null;}
  }
  return {
    async list(){await synchronizeAssessments();await serial;await ready();return {workflow:'keyword-training-v1',trainingScope:'all',autoCreate:true,autoExecute:false,resume:true,busy:!!active,jobs:await Promise.all(state.jobs.filter(job=>!isRetired(job.role,job.createdAt)).map(async job=>({...structuredClone(job),metrics:job.runId&&service.evaluationSummary?await service.evaluationSummary(job.runId):null}))),defaults:{sampleCount:CLASSIFIER_SAMPLE_COUNT,costLimit:false}};},
    async usageRecords(ids){await serial;const saved=state||await read(file),wanted=new Set(ids);return structuredClone(saved.jobs.filter(j=>wanted.has(j.id)).map(j=>Object.fromEntries(['id','role','status','createdAt','schemaUsage','semanticUsage','labelUsage'].map(k=>[k,j[k]]))));},
    async enqueue({taskId,label,inputFile,role,rows,keywords='',trainingScope='all',readinessFingerprint=null}){
      if(!['all','dataset'].includes(trainingScope)||trainingScope==='dataset'&&!String(inputFile).startsWith('kb://task/'))throw Error('无效训练范围');
      const seeds=trainingKeywords(keywords);keywords=seeds.join('，');
      const global=inputFile==='kb://all'&&taskId==='all'&&seeds.length>0;
      if(!taskId||!role||!global&&(!String(inputFile).startsWith('kb://task/')||decodeURIComponent(new URL(inputFile).pathname.slice(1))!==taskId)||!Number.isSafeInteger(rows)||rows<=0)throw Error('请选择有岗位数据的数据源，全库训练须输入明确岗位检索词');
      return mutate(()=>{const key=createHash('sha256').update(JSON.stringify([taskId,inputFile,role,rows,...(keywords?[keywords]:[]),...(trainingScope==='dataset'?['dataset',readinessFingerprint]:[])])).digest('hex');const existing=state.jobs.find(j=>j.key===key&&!isRetired(j.role,j.createdAt)&&(!keywords||!finished.has(j.status)));if(existing)return existing;
        const job={id:randomUUID(),key,taskId,label,inputFile,role,keywords,trainingScope,readinessFingerprint,sourceRows:rows,status:'queued',sampleCount:CLASSIFIER_SAMPLE_COUNT,costLimit:false,message:`待启动：准备技能职责 → ${trainingScope==='dataset'?'本采集范围':'全库'}选样 → Qwen标注 → 训练评测`,createdAt:now(),updatedAt:now()};state.jobs.unshift(job);return job;});
    },
    async start(id,{confirmed,sampleCount=CLASSIFIER_SAMPLE_COUNT,schemaBudget=null,labelBudget=null}={}){
      if(confirmed!==true)throw Error('需明确确认本次模型处理');
      if(sampleCount!==CLASSIFIER_SAMPLE_COUNT)throw Error('岗位分类器标注量固定为500条，请刷新界面后重试');
      await ready();const selected=find(id);if(isRetired(selected.role,selected.createdAt))throw Error('该分类器训练记录已删除，请创建新任务');
      if(!Number.isInteger(sampleCount)||sampleCount<120||sampleCount>2000)throw Error('请填写有效抽样条数');
      const job=await mutate(async()=>{const job=find(id);if(active||running.has(job.status))throw Error('已有队列任务运行中');if(job.status!=='queued')throw Error('此任务已执行，不自动付费重试；请查看原训练记录');const status=await service.status('');if(status.busy)throw Error('已有规范、标注或训练任务运行中');if(!status.credentials?.configured)throw Error('请先配置Qwen标注密钥');const schema=await service.schemas.status(job.inputFile,job.role);const notes=job.keywords?'用户输入的岗位检索关键词：'+job.keywords:'';if((!schema.approved?.schema?.retrieval?.skill_keywords?.length||notes&&schema.approved.notes!==notes)&&!schema.model?.configured)throw Error('请先配置DeepSeek检索词扩展模型');Object.assign(job,{status:'drafting',sampleCount,schemaBudget,labelBudget,confirmedAt:now(),cancelRequested:false,updatedAt:now()});active=id;return job;});
      void execute(id);return job;
    },
    async resume(id,{confirmed}={}){
      if(confirmed!==true)throw Error('请确认从断点继续本轮');
      const job=await mutate(async()=>{
        const job=find(id);if(active)throw Error('已有训练任务运行中');
        if(job.status==='rejected'&&job.runId&&!isRetired(job.role,job.createdAt)){
          if((await service.status('')).busy)throw Error('已有规范、标注或训练任务运行中');
          await service.activate(job.runId,job.inputFile);
          Object.assign(job,{status:'completed',eligible:true,progress:null,cancelRequested:false,message:'训练已完成，评测指标已保留，等待岗位数据准备',updatedAt:now()});
          return job;
        }
        const retryPreparation=preparationRetryable(job);
        if(!retryPreparation&&(!['failed','interrupted','cancelled'].includes(job.status)||!job.runId&&!schemaRetryable(job))||isRetired(job.role,job.createdAt))throw Error('该训练任务不可继续');
        if((await service.status('')).busy)throw Error('已有规范、标注或训练任务运行中');
        Object.assign(job,{status:job.runId?'labeling':retryPreparation?'retrieving':'drafting',savedAssessment:null,cancelRequested:false,message:job.runId?'恢复原轮次及固定样本':retryPreparation?'重新核验当前索引和样本，复用已确认规范及累计费用':'重新生成标注规范，保留原任务与累计费用',updatedAt:now()});active=id;return job;
      });
      if(job.status==='completed'){try{await onQualified(job.role);}catch(error){await update(id,{dataPreparationError:clean(error)});}return job;}
      void execute(id,!!job.runId);return job;
    },
    async cancel(id){return mutate(()=>{const job=find(id);if(finished.has(job.status))return job;preparationControllers.get(id)?.abort(Error('用户停止技能职责准备'));return Object.assign(job,{cancelRequested:true,updatedAt:now()},job.status==='queued'?{status:'cancelled',message:'已取消待执行任务，未调用模型'}:{});});},
  };
}

export function createInsightTrainingHandler({queue,catalog,enqueueTask,removeRole}){
  return async(req,res,pathname)=>{
    if(!['/api/insights/classifiers','/api/insights/classifiers/delete','/api/insights/training','/api/insights/training/create','/api/insights/training/start','/api/insights/training/cancel','/api/insights/training/resume'].includes(pathname))return false;
    const json=(code,value)=>{res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));};
    try{
      const host=new URL('http://'+req.headers.host);
      if(!['127.0.0.1','localhost'].includes(host.hostname)||req.headers['sec-fetch-site']==='cross-site'||req.headers.origin&&req.headers.origin!==host.origin){json(403,{error:'仅允许当前本机控制台'});return true;}
      if(req.method==='GET'&&pathname==='/api/insights/classifiers'){
        const result=await catalog(),training=await queue.list(),roles=new Map(result.roles.map(r=>[r.role,r]));
        for(const job of training.jobs)if(!roles.has(job.role))roles.set(job.role,{role:job.role,status:job.status,source:'queue',inputFile:job.inputFile});
        const entries=[...roles.values()];json(200,{roles:entries,readyCount:entries.filter(r=>r.status==='ready').length,pendingCount:entries.filter(r=>r.status!=='ready').length});
      }else if(req.method==='GET'&&pathname==='/api/insights/training')json(200,await queue.list());
      else if(req.method==='POST'&&(pathname.startsWith('/api/insights/training/')||pathname==='/api/insights/classifiers/delete')){
        if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw Error('请使用JSON请求');
        let bytes=0;const chunks=[];for await(const chunk of req){bytes+=chunk.length;if(bytes>32768)throw Error('请求体过大');chunks.push(chunk);}
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),action=pathname.split('/').at(-1);
        const allowed={create:['taskId','keywords'],start:['id','confirmed','sampleCount','schemaBudget','labelBudget'],cancel:['id'],resume:['id','confirmed'],delete:['role','confirmed']}[action];
        if(!body||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))throw Error('不支持的请求参数');
        if(action==='create')json(200,{job:await enqueueTask(body.taskId,{keywords:body.keywords})});
        if(action==='start')json(202,{job:await queue.start(body.id,body)});
        if(action==='cancel')json(200,{job:await queue.cancel(body.id)});
        if(action==='resume')json(202,{job:await queue.resume(body.id,body)});
        if(action==='delete'){
          if(!removeRole)throw Error('后台尚未加载分类器删除接口，请重启');
          if((await queue.list()).busy)throw Error('训练队列正在运行，请结束后删除');
          json(200,await removeRole(body.role,{confirmed:body.confirmed}));
        }
      }else json(405,{error:'接口不支持此请求方法'});
    }catch(error){json(400,{error:clean(error)});}return true;
  };
}
