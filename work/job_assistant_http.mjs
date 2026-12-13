import {diagnosticStage} from './assistant_diagnostics.mjs';
import {employmentTags} from '../job_collector_ui/public/job-dimensions.js';
import {refreshPreparationTurns} from './consultation-preparation.mjs';
import {userTaskPolicy} from './assistant_user_tasks.mjs';
import {answerJobDecision,generateGroundedAdvice,modelAvailability} from './job_decision_assistant.mjs';
import {cohortConditionValue} from '../job_collector_ui/public/insight-cohorts.js';
import {createChatAgent} from './job_assistant_chat.mjs';
import {extractResumeAttachment} from './job_assistant_resume.mjs';
import {resumeMessage} from './job_assistant_resume.mjs';
import {collectionOnlyIndex} from './job_assistant_collection.mjs';
import {storageError} from './knowledge_storage.mjs';
import {isInterviewQuestion,interviewOnlyIndex} from './job_assistant_interviews.mjs';
import {requestBudget} from './assistant_request_budget.mjs';
import {workspaceIntent} from './career_workspace.mjs';
import {observedHandler,observeRequest,observeResponse,tracingStatus} from './assistant_observability.mjs';
import {contextPolicyVersion} from './assistant_context.mjs';
import {capabilityPolicyVersion} from './assistant_node_capabilities.mjs';
import path from 'node:path';
import {createMaterialStore} from './assistant_materials.mjs';
import {createMaterialPreview} from './material_preview.mjs';
import {createMaterialAgent} from './assistant_material_agent.mjs';
import {createRecruiterModel} from './job-recruiter-model.mjs';
import {prepareRequestInput} from './assistant_request_input.mjs';
import {createRequestPipeline} from './assistant_request_pipeline.mjs';
function json(res,status,value){observeResponse(value);res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));}
export function createAssistantHandler(store,credentials=null,chatOptions={}){
  const materialDirectory=chatOptions.materialDirectory||(chatOptions.attachmentUsageDir?path.join(path.dirname(chatOptions.attachmentUsageDir),'materials'):null);
  const materialStore=chatOptions.materialStore||(materialDirectory?createMaterialStore(materialDirectory):null);
  const materialPreview=materialStore?createMaterialPreview(materialStore):null;
  const materialAgent=materialStore&&chatOptions.repository?createMaterialAgent({store:materialStore,repository:chatOptions.repository,modelFactory:chatOptions.materialModelFactory||(id=>createRecruiterModel({credentials,runtimeDir:path.join(materialDirectory,'answer-usage',id)}))}):null;
  chatOptions={...chatOptions,materialStore};
  let active=0;
  const chat=createChatAgent({getModel:()=>credentials?credentials.load():Promise.resolve(process.env),candidateSearch:store.searchCandidates?.bind(store),loadComparisonIndex:store.load?.bind(store),...chatOptions});
  const requestPipeline=createRequestPipeline({repository:chatOptions.repository,dispatch:async(body,semantic,options)=>{
    if(semantic.reference)return chat.recallRecognized(body,semantic,options);
    if(semantic.materials)return materialAgent?.run(body,semantic,options);
    if(semantic.career_plan||chatOptions.mixedAgent?.accepts?.(semantic))return chatOptions.mixedAgent?.run(body,semantic,options);
    if(semantic.workspace_operation)return chatOptions.workspace?.run(body,semantic,options);
    if(semantic.plan||semantic.consultation_status||semantic.scope_choice)return chatOptions.insightAgent?.run(body,semantic,options);
    if(semantic.route==='collection')return chat.runRecognized(collectionOnlyIndex,{...body,useModel:true},semantic,options.signal,options.emit,true);
    return null;
  }});
  const interviewMetadata=async()=>{try{return chatOptions.interviewStore?await chatOptions.interviewStore.metadata():{posts:0,available:false};}catch{return {posts:0,available:false,warning:'面经目录读取失败，不代表空库'};}};
  const unavailableIndex=error=>{
    console.error('[assistant-index-unavailable]',JSON.stringify({code:error.code||'ASSISTANT_INDEX_LOAD_FAILED',message:String(error.message||'岗位索引加载失败').slice(0,500)}));
    return {...interviewOnlyIndex,jd_index_state:'unavailable'};
  };
  const loadIndex=async(body,options={})=>{try{
    if(store.consultationIndex&&body.resume==null&&resumeMessage(String(body.message||''))===null&&await chat.isConsultationMessage(chat.intentMessage(body),body.conversationId))return await store.consultationIndex(options);
    return await store.load(options);
  }catch(error){if(options.signal?.aborted)throw options.signal.reason;if(chatOptions.interviewStore&&isInterviewQuestion(body.message))return unavailableIndex(error);throw error;}};
  const handler=async(req,res,pathname)=>{
    if(pathname==='/api/assistant/observability'&&req.method==='GET'){json(res,200,await tracingStatus());return true;}
    if(!['/api/assistant/material/preview','/api/assistant/material/preview/file','/api/assistant/materials','/api/assistant/material','/api/assistant/material/file','/api/assistant/context','/api/assistant/ask','/api/assistant/model','/api/assistant/chat','/api/assistant/action','/api/assistant/reset','/api/assistant/attachment','/api/assistant/sessions','/api/assistant/session','/api/assistant/snapshot','/api/assistant/workspace','/api/assistant/workspace/profiles','/api/assistant/workspace/action','/api/assistant/workspace/artifact','/api/assistant/workspace/prepare','/api/assistant/continuation','/api/assistant/preparation'].includes(pathname))return false;
    const budget=['/api/assistant/context','/api/assistant/ask','/api/assistant/chat'].includes(pathname)?requestBudget(res,chatOptions.requestTimeoutMs??(pathname==='/api/assistant/chat'?300000:180000)):null;
    const wait=operation=>budget?budget.wait(operation):Promise.resolve().then(operation);
    try{
      // Reject browser requests from unrelated origins, including on the main console.
      const origin=req.headers.origin;
      if(origin){let url;try{url=new URL(origin);}catch{}if(!url||url.protocol!=='http:'||!['127.0.0.1','localhost'].includes(url.hostname)||!['8788','8765','8791',String(req.headers.host||'').split(':').pop()].includes(url.port)){json(res,403,{error:'仅允许本机控制台访问'});return true;}}
      if(pathname.startsWith('/api/assistant/material/preview')){
        if(req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'仅允许本机控制台访问'});return true;}
        if(!materialPreview)throw Error('资料归档尚未启用');
        const q=new URL(req.url,'http://localhost').searchParams;
        if(pathname.endsWith('/file')&&req.method==='GET'){
          const f=await materialPreview.file(q.get('id'),q.get('revision'),q.get('asset'));
          res.writeHead(200,{'content-type':f.mime,'content-length':f.bytes.length,'cache-control':'no-store','x-content-type-options':'nosniff','x-frame-options':'SAMEORIGIN'});res.end(f.bytes);return true;
        }
        let result;
        if(pathname.endsWith('/preview')&&req.method==='POST'){
          if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw Error('请使用 JSON 提交源码');
          const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>1200000)throw Error('源码过大');chunks.push(c);}
          const body=JSON.parse(Buffer.concat(chunks));if(!body||Object.keys(body).some(k=>!['id','source'].includes(k))||typeof body.source!=='string')throw Error('源码参数无效');
          result=await materialPreview.prepare(body.id,{source:body.source,retry:true});
        }else if(pathname.endsWith('/preview')&&req.method==='GET')result=await materialPreview.prepare(q.get('id'),{revision:q.get('revision')||undefined,retry:q.get('retry')==='1'});
        else{json(res,405,{error:'请求方法不支持'});return true;}
        res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(result));return true;
      }
      if(['/api/assistant/materials','/api/assistant/material','/api/assistant/material/file'].includes(pathname)){
        if(req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'仅允许本机控制台访问'});return true;}
        if(!materialStore)throw Error('资料归档尚未启用');
        if(req.method!=='GET'){json(res,405,{error:'请使用只读查询'});return true;}
        const q=new URL(req.url,'http://localhost').searchParams;
        if(pathname.endsWith('/materials'))json(res,200,await materialStore.search({query:q.get('query')||'',offset:Number(q.get('offset')||0)}));
        else if(pathname.endsWith('/file')){
          const f=await materialStore.file(q.get('id')),inline=q.get('download')!=='1'&&(f.mime==='application/pdf'||f.mime.startsWith('image/'));
          res.writeHead(200,{'content-type':f.mime,'content-length':f.bytes.length,'content-disposition':`${inline?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,'cache-control':'no-store','x-content-type-options':'nosniff','x-frame-options':'SAMEORIGIN'});res.end(f.bytes);
        }else{
          // File contents are local evidence, not a new LangSmith input/output.
          const document=await materialStore.get(q.get('id'));res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(document));
        }return true;
      }
      if(pathname==='/api/assistant/continuation'&&req.method==='GET'){json(res,200,chatOptions.insightAgent?await chatOptions.insightAgent.continuation(new URL(req.url,'http://localhost').searchParams.get('conversationId')):{pending:false});return true;}
      if(pathname==='/api/assistant/preparation'){
        if(req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'仅允许本机工作台访问'});return true;}
        if(!chatOptions.preparation)throw Error('后台未加载数据准备流程');
        if(req.method!=='POST'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){json(res,405,{error:'请使用 JSON 操作'});return true;}
        let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>16384)throw Error('请求体过大');chunks.push(c);}
        const body=JSON.parse(Buffer.concat(chunks));if(!body||Array.isArray(body)||Object.keys(body).some(k=>!['conversationId','actionId','decision','revision','changes'].includes(k)))throw Error('准备参数无效');
        json(res,200,{action:await chatOptions.preparation.decide(body)});return true;
      }
      if(pathname.startsWith('/api/assistant/workspace')){
        if(req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'仅允许本机工作台访问'});return true;}
        if(!chatOptions.workspace)throw Error('当前服务尚未加载会话工作台');
        if(req.method==='GET'&&pathname.endsWith('/profiles')){
          const q=new URL(req.url,'http://localhost').searchParams;
          const data=await chatOptions.workspace.profilePanel.view({conversationId:q.get('conversationId'),profileId:q.get('profileId')||undefined,version:q.get('version')||undefined});
          res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(data));return true;
        }
        if(req.method==='GET'&&pathname==='/api/assistant/workspace'){json(res,200,await chatOptions.workspace.status(new URL(req.url,'http://localhost').searchParams.get('conversationId')));return true;}
        if(req.method!=='POST'||!String(req.headers['content-type']||'').startsWith('application/json')){json(res,405,{error:'请求方法不支持'});return true;}
        let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>16384)throw Error('请求体过大');chunks.push(c);}const body=JSON.parse(Buffer.concat(chunks));
        if(pathname.endsWith('/profiles')){
          if(!body||Object.keys(body).some(k=>!['conversationId','profileId','action','baseVersion','message'].includes(k)))throw Error('画像操作参数无效');
          if(body.action==='select')json(res,200,await chatOptions.workspace.profilePanel.select(body));
          else if(body.action==='delete')json(res,200,await chatOptions.workspace.profilePanel.remove(body));
          else if(body.action==='edit'&&chatOptions.mixedAgent)json(res,200,await chatOptions.workspace.profilePanel.edit(body,(...args)=>chatOptions.mixedAgent.run(...args)));
          else throw Error('不支持的画像操作');
        }
        else if(pathname.endsWith('/artifact'))json(res,200,await chatOptions.workspace.artifact(body));
        else if(pathname.endsWith('/prepare'))json(res,200,await chatOptions.workspace.propose(body));
        else if(pathname.endsWith('/action'))json(res,200,(await chatOptions.mixedAgent?.decide?.(body))??await chatOptions.workspace.decide(body));
        else throw Error('工作台操作无效');return true;
      }
      if(req.method==='GET'&&pathname.endsWith('/model')){json(res,200,credentials?await credentials.status():modelAvailability());return true;}
      if(req.method==='GET'&&pathname.endsWith('/snapshot')){json(res,200,store.snapshotStatus?await store.snapshotStatus():{available:false,status:'unsupported'});return true;}
      if(req.method==='GET'&&pathname.endsWith('/sessions')){json(res,200,{sessions:await chat.list(),persistent:!!chatOptions.repository,collection_flow_version:5,context_policy:contextPolicyVersion,history_archive:!!chatOptions.repository?.history});return true;}
      if(req.method==='GET'&&pathname.endsWith('/context')){
        res.setHeader('x-job-assistant-node-capabilities',capabilityPolicyVersion);
        res.setHeader('x-job-assistant-user-tasks',userTaskPolicy);
        res.setHeader('x-job-assistant-consultation','1');
        res.setHeader('x-job-assistant-raw-evidence',store.searchCandidates?'1':'0');
        // Opening a chat is not a request to classify/tokenize the entire KB.
        // Keep the full context contract for existing analytical consumers.
        if(new URL(req.url,'http://localhost').searchParams.get('summary')==='1'&&store.metadata){
          let meta;try{meta=await wait(()=>store.metadata());}catch(error){if(budget.signal.aborted)throw budget.signal.reason;if(!chatOptions.interviewStore)throw error;meta={revision:null,rows:0};}
          json(res,200,{assistant_flow_version:6,message_editing:true,image_ocr:!!credentials&&!!chatOptions.attachmentUsageDir,streaming:true,intent_recognition:!!chatOptions.intentRecognition,inline_insights:!!chatOptions.insightAgent,query_engine:chatOptions.insightAgent?'langgraph':null,knowledge:true,revision:meta.revision,candidate_rows:meta.rows,index_deferred:true,snapshot:store.snapshotStatus?await wait(()=>store.snapshotStatus()):null,interview_knowledge:await wait(interviewMetadata),collection_control:!!chatOptions.collectionControl,model:credentials?await wait(()=>credentials.status()):modelAvailability()});return true;
        }
        let index;try{index=await wait(()=>store.load({signal:budget.signal}));}catch(error){if(budget.signal.aborted)throw budget.signal.reason;if(chatOptions.interviewStore)index=unavailableIndex(error);else if(chatOptions.collectionControl)index=collectionOnlyIndex;else throw error;}
        const options=Object.fromEntries(['city','experience','education','employment_type'].map(field=>[field,[...new Set(index.jobs.flatMap(j=>field==='employment_type'?employmentTags(j):[cohortConditionValue(j,field)]))].sort((a,b)=>a.localeCompare(b,'zh-CN'))]));
        json(res,200,{assistant_flow_version:6,message_editing:true,image_ocr:!!credentials&&!!chatOptions.attachmentUsageDir,streaming:true,features:['career_goal','salary_benchmark','job_details','clarification','multi_city_role','resumable_task','data_admission','scoped_tools','live_execution','flexible_query_scope','market_salary_scope','role_scope_edits','tool_failure_recovery','interview_retrieval'],interview_knowledge:await interviewMetadata(),data_quality:index.report.data_quality,role:index.report.role,generated_at:index.report.generated_at,indexed_jobs:index.jd_index_state==='unavailable'?null:index.jobs.length,
          jd_index_state:index.jd_index_state||'ready',verified_sources:index.jobs.filter(j=>j.source_verified).length,roles:index.report.roles||[index.report.role],knowledge:!!index.report.knowledge,revision:index.report.revision,candidate_rows:index.report.candidate_rows,options,model:credentials?await credentials.status():modelAvailability(),
          collection_control:!!chatOptions.collectionControl,retrieval:'JD与牛客面经双源只读检索；面试问题优先召回面经，题频按去重原文计算；采集写操作仍需确认',privacy:'历史会话本机加密保存；启用资料库后，新上传文件原件及解析正文保存在本机，重启后仍可查阅。回答会按需向已配置模型发送脱敏的资料正文及岗位证据；原文件预览由本机提供。'});return true;
      }
      if(req.method!=='POST'||!['/api/assistant/ask','/api/assistant/model','/api/assistant/chat','/api/assistant/action','/api/assistant/reset','/api/assistant/attachment','/api/assistant/session','/api/assistant/snapshot'].includes(pathname)){json(res,405,{error:'请求方法不支持'});return true;}
      if(!String(req.headers['content-type']||'').startsWith('application/json')){json(res,415,{error:'仅接受JSON'});return true;}
      if(active>=3){json(res,429,{error:'助手繁忙，请稍后重试'});return true;}
      const limit=pathname.endsWith('/attachment')?14*1024*1024:pathname.endsWith('/chat')?512*1024:200000;
      const chunks=await wait(async()=>{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw new Error('请求体过大');chunks.push(chunk);}return chunks;});
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new Error('请求JSON格式不正确');}
      if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('请输入JSON对象');
      observeRequest(body);
      if(pathname.endsWith('/snapshot')){
        if(Object.keys(body).some(key=>key!=='action')||body.action!=='refresh')throw Error('不支持的快照操作');
        if(!store.refreshSnapshots)throw Error('后台尚未加载快照刷新机制');
        json(res,202,await store.refreshSnapshots());return true;
      }
      if(pathname.endsWith('/session')){
        const result=body.action==='history'?await chat.history(body.id,{offset:body.offset,limit:body.limit}):body.action==='evidence'?await chat.evidence(body.id,{ref:body.ref,position:body.position,offset:body.offset,limit:body.limit}):body.action==='read'?await chat.view(body.id):body.action==='rename'?await chat.rename(body.id,body.title):body.action==='delete'?await chat.remove(body.id):body.action==='restore'?await chat.restore(body.id):null;
        if(!result)throw new Error('不支持的会话操作');
        if(['read','history'].includes(body.action)&&chatOptions.preparation&&result.turns?.some(row=>[row.turn.result?.action,...(row.turn.result?.additionalActions||[])].some(a=>a?.operation==='consultation_preparation'))){
          const current=await chatOptions.preparation.status(body.id);result.turns=refreshPreparationTurns(result.turns,current.preparations);
        }
        json(res,200,result);return true;
      }
      if(pathname.endsWith('/reset')){json(res,200,chat.reset(body.conversationId));return true;}
      if(pathname.endsWith('/model')){
        if(!credentials){json(res,503,{error:'此服务不支持本机密钥保存，请启动新版助手服务'});return true;}
        try{json(res,200,await credentials.save(body));}catch{json(res,400,{error:'模型配置保存失败，请检查供应商、模型ID和新密钥；需要当前Windows账户支持DPAPI。'});}return true;
      }
      active++;
      try{
        if(pathname.endsWith('/attachment')){const parsed=await extractResumeAttachment(body,{credentials,usageDirectory:chatOptions.attachmentUsageDir});const material=materialStore?await materialStore.save(body,parsed):null;json(res,200,{...parsed,...(material?{material}:{})});return true;}
        if(pathname.endsWith('/action')){json(res,200,await chat.action(body));return true;}
        if(pathname.endsWith('/chat')&&chatOptions.intentRecognition){
          const streaming=String(req.headers.accept||'').includes('text/event-stream');let heartbeat;
          const emit=event=>{if(streaming&&!res.destroyed&&!res.writableEnded)res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);};
          if(streaming){res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform'});res.flushHeaders();heartbeat=setInterval(()=>{if(!res.destroyed&&!res.writableEnded)res.write(': heartbeat\n\n');},10000);heartbeat.unref();}
          try{
            emit({type:'phase',phase:'routing',message:'已接收请求，正在读取本轮资料并理解全部需求'});
            body=await wait(()=>diagnosticStage('request.input',()=>prepareRequestInput(body,materialStore,{repository:chatOptions.repository})));
            body=await wait(()=>diagnosticStage('request.prepare_intent',()=>chat.prepareIntent(body,budget.signal,emit)));
            const turn=await wait(()=>diagnosticStage('request.semantic_pipeline',()=>requestPipeline(body,chat.semanticIntent(body),{signal:budget.signal,emit})));
            observeResponse(turn);if(streaming)emit({type:'done',turn});else json(res,200,turn);
          }catch(error){if(streaming){observeResponse({error:error.message});emit({type:'error',message:String(storageError(error).message).slice(0,300)});}else throw error;}
          finally{clearInterval(heartbeat);if(streaming&&!res.destroyed)res.end();}
          return true;
        }
        if(pathname.endsWith('/chat')&&materialStore&&Array.isArray(body.attachments)){
          if(body.attachments.length>8)throw Error('附件数量超过限制');
          body.attachments=await Promise.all(body.attachments.map(async a=>{if(!a.materialId)return a;const d=await diagnosticStage('request.attachment_read',()=>materialStore.get(a.materialId));return {...a,name:d.name,materialId:d.id,storagePath:d.storage_path};}));
          if(body.attachments.length)body.filename=body.attachments.map(a=>a.name).join('、').slice(0,240);
        }
        if(pathname.endsWith('/chat')&&(!workspaceIntent(body.message)||['training','profile','matching'].includes(workspaceIntent(body.message))))body=await wait(()=>diagnosticStage('request.prepare_intent',()=>chat.prepareIntent(body,budget.signal)));
        if(pathname.endsWith('/chat')&&materialAgent&&chat.semanticIntent(body)?.materials){
          const turn=await wait(()=>materialAgent.run(body,chat.semanticIntent(body),{signal:budget.signal}));
          observeResponse(turn);if(String(req.headers.accept||'').includes('text/event-stream')){res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store'});res.end(`event: done\ndata: ${JSON.stringify({type:'done',turn})}\n\n`);}else json(res,200,turn);return true;
        }
        if(pathname.endsWith('/chat')){
          const recalled=await wait(()=>diagnosticStage('request.recall',()=>chat.recall(body)));
          if(recalled){
            if(String(req.headers.accept||'').includes('text/event-stream')){res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store'});res.end(`event: done\ndata: ${JSON.stringify({type:'done',turn:recalled})}\n\n`);}
            else json(res,200,recalled);return true;
          }
        }
        if(pathname.endsWith('/chat')&&chatOptions.mixedAgent&&(chat.semanticIntent(body)?.career_plan||chatOptions.mixedAgent.accepts?.(chat.semanticIntent(body)))){
          budget.setTimeoutMs(chatOptions.careerRequestTimeoutMs??chatOptions.requestTimeoutMs??300000);
          const streaming=String(req.headers.accept||'').includes('text/event-stream');let heartbeat;
          const emit=event=>{if(event.type==='error')observeResponse({error:event.message});if(streaming&&!res.destroyed&&!res.writableEnded)res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);};
          if(streaming){res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform'});res.flushHeaders();heartbeat=setInterval(()=>{if(!res.destroyed&&!res.writableEnded)res.write(': heartbeat\n\n');},10000);heartbeat.unref();}
          try{const turn=await wait(()=>diagnosticStage('request.mixed_agent',()=>chatOptions.mixedAgent.run(body,chat.semanticIntent(body),{signal:budget.signal,emit})));observeResponse(turn);if(streaming)emit({type:'done',turn});else json(res,200,turn);}
          catch(error){if(streaming)emit({type:'error',message:String(error.message).slice(0,300)});else throw error;}
          finally{clearInterval(heartbeat);if(streaming&&!res.destroyed)res.end();}return true;
        }
        if(pathname.endsWith('/chat')&&chatOptions.workspace&&(!chatOptions.insightAgent||workspaceIntent(body.message)!=='analysis')){
          const turn=await wait(()=>diagnosticStage('request.workspace',()=>chatOptions.workspace.run(body,chat.semanticIntent(body))));
          if(turn){
            observeResponse(turn);
            if(String(req.headers.accept||'').includes('text/event-stream')){res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store'});res.end(`event: done\ndata: ${JSON.stringify({type:'done',turn})}\n\n`);}
            else json(res,200,turn);return true;
          }
        }
        const collectionMode=()=>chatOptions.collectionControl&&pathname.endsWith('/chat')&&body.resume==null&&resumeMessage(String(body.message||''))===null?chat.intentRoute(body)==='career'?false:['collection','clarify'].includes(chat.intentRoute(body))?true:chat.isCollectionMessage(chat.intentMessage(body),body.conversationId):false;
        if(pathname.endsWith('/chat')&&String(req.headers.accept||'').includes('text/event-stream')){
          res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform','x-accel-buffering':'no'});res.flushHeaders();
          const emit=event=>{if(event.type==='done')observeResponse(event.turn);else if(event.type==='error')observeResponse({error:event.message});if(!res.destroyed&&!res.writableEnded)res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);};
          const heartbeat=setInterval(()=>{if(!res.destroyed&&!res.writableEnded)res.write(': heartbeat\n\n');},10000);heartbeat.unref();
          try{
            emit({type:'phase',phase:'routing',message:'已接收请求，正在核对会话与任务类型'});
            body=await wait(()=>chat.prepareIntent(body,budget.signal,emit));
            if(chat.semanticIntent(body)?.career_plan)budget.setTimeoutMs(chatOptions.careerRequestTimeoutMs??chatOptions.requestTimeoutMs??300000);
            const inline=chatOptions.insightAgent?await wait(()=>chatOptions.insightAgent.run(body,chat.semanticIntent(body),{signal:budget.signal,emit})):null;
            if(inline){emit({type:'done',turn:inline});return true;}
            const collection=await wait(collectionMode);
            emit({type:'phase',phase:'loading',message:collection?'已接收请求，正在连接采集中心':isInterviewQuestion(body.message)?'正在连接岗位与面经证据库':'已接收请求，正在读取已入库的岗位证据'});
            const index=collection?collectionOnlyIndex:await wait(()=>loadIndex(body,{signal:budget.signal,onProgress:progress=>emit({type:'phase',...progress})}));
            const turn=await wait(()=>chat.run(index,body,budget.signal,emit));
            // Publish only the grounded/validated answer. Provider drafts and
            // private reasoning are never forwarded, even on failed citations.
            emit({type:'answer_start',message:'核验完成，正在呈现答复'});
            const letters=Array.from(turn.answer||'');
            for(let n=0;n<letters.length;n+=96){if(budget.signal.aborted)return true;emit({type:'answer_delta',text:letters.slice(n,n+96).join('')});}
            emit({type:'done',turn});
          }catch(error){emit({type:'error',message:String(storageError(error).message||'本轮未完成').slice(0,300)});}
          finally{clearInterval(heartbeat);if(!res.destroyed)res.end();}
          return true;
        }
        if(pathname.endsWith('/chat')){body=await wait(()=>diagnosticStage('request.prepare_intent',()=>chat.prepareIntent(body,budget.signal)));if(chat.semanticIntent(body)?.career_plan)budget.setTimeoutMs(chatOptions.careerRequestTimeoutMs??chatOptions.requestTimeoutMs??300000);}
        if(pathname.endsWith('/chat')&&chatOptions.insightAgent){const inline=await wait(()=>chatOptions.insightAgent.run(body,chat.semanticIntent(body),{signal:budget.signal}));if(inline){json(res,200,inline);return true;}}
        const collection=await wait(collectionMode);
        const index=collection?collectionOnlyIndex:await wait(()=>loadIndex(body,{signal:budget.signal}));
        if(pathname.endsWith('/chat')){
          const turn=await wait(()=>chat.run(index,body,budget.signal));if(!res.destroyed)json(res,200,turn);return true;
        }
        const result=answerJobDecision(index,body);
        if(body.useModel===true&&result.status==='ready'){
          try{result.advice=await wait(async()=>generateGroundedAdvice(result,String(body.question||''),credentials?await credentials.load():process.env,undefined,budget.signal));}
          catch{if(budget.signal.aborted)throw budget.signal.reason;result.model_warning='AI建议生成失败或引用无效；已保留本地统计与证据。请检查本机模型配置后重试。';}
        }
        json(res,200,result);
      }finally{active--;}
    }catch(error){if(!res.headersSent&&!res.destroyed)json(res,error.code==='ASSISTANT_REQUEST_TIMEOUT'?504:400,{error:error.code==='ENOENT'?'尚无岗位洞察报告，请先生成分析':String(storageError(error).message||'请求失败').slice(0,300),...(pathname.endsWith('/attachment')&&error.usage?{usage:error.usage}:{})});else if(!res.destroyed)res.end();}
    finally{budget?.dispose();}
    return true;
  };
  return observedHandler(handler);
}
