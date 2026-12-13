import {diagnosticStage,diagnosedRequest,diagnosticRequestId} from './assistant_diagnostics.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {Client} from 'langsmith';
import {traceable,getCurrentRunTree} from 'langsmith/traceable';
import {windowsProtect} from './job_assistant_credentials.mjs';

const requests=new AsyncLocalStorage();
let cached,client,cachedClientKey;
export const configFile=()=>process.env.JOB_LANGSMITH_CONFIG||path.join(process.env.JOB_UI_DATA_DIR||path.resolve('ui_data'),'assistant_private','langsmith.json');
export function scrubTrace(value,depth=0){
  if(depth>18)return '[depth limit]';
  if(typeof value==='string')return value.replace(/\b(?:lsv2_[\w-]+|sk-[\w-]+)\b/g,'[secret hidden]').replace(/Bearer\s+[^\s"']+/gi,'Bearer [hidden]').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[email hidden]').replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g,'[phone hidden]').replace(/(?<!\d)\d{17}[\dXx](?!\w)/g,'[ID hidden]').replace(/((?:姓名|联系人)\s*[:：])[^\s,，;；\n]+/g,'$1[hidden]').slice(0,16000);
  if(Array.isArray(value))return value.slice(0,100).map(v=>scrubTrace(v,depth+1));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k,v])=>typeof v!=='function'&&!/^(?:api_?key|encrypted_key|authorization|cookie|password|token|secret|env|headers|resume|pendingResume|attachment|attachments|base64|file_content|raw_resume|reasoning_content)$/i.test(k)).map(([k,v])=>[k,scrubTrace(v,depth+1)]));
  return typeof value==='bigint'?String(value):value;
}
export async function tracingConfig(){
  const explicit=process.env.LANGSMITH_TRACING;
  if(explicit==='false')return {enabled:false,reason:'disabled'};
  try{
    let stored={};const filename=configFile();
    const stat=await fs.stat(filename).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(stat){
      const stamp=filename+':'+stat.mtimeMs;
      if(cached?.stamp!==stamp){
        const data=JSON.parse(await fs.readFile(filename,'utf8'));
        cached={stamp,data:{...data,apiKey:data.encrypted_key?await windowsProtect('decrypt',data.encrypted_key):''}};
      }
      stored=cached.data;
    }
    const apiKey=process.env.LANGSMITH_API_KEY||stored.apiKey||'';
    const endpoint=process.env.LANGSMITH_ENDPOINT||stored.endpoint||'https://api.smith.langchain.com';
    const url=new URL(endpoint);
    if(url.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(url.hostname))throw Error('invalid_endpoint');
    if(url.username||url.password||url.search||url.hash)throw Error('invalid_endpoint');
    return {enabled:(explicit==='true'||stored.enabled===true)&&!!apiKey,reason:apiKey?'configured':'missing_key',apiKey,endpoint:url.href.replace(/\/$/,''),project:process.env.LANGSMITH_PROJECT||stored.project||'job-consultation-agent',workspaceId:process.env.LANGSMITH_WORKSPACE_ID||stored.workspaceId||''};
  }catch{return {enabled:false,reason:'invalid_local_config'};}
}
export async function tracingStatus(){
  const c=await tracingConfig();return {enabled:c.enabled,reason:c.reason,project:c.project||'job-consultation-agent',endpoint:c.endpoint||'https://api.smith.langchain.com',credential_present:!!c.apiKey,config_file:configFile(),connected:'not_verified',coverage:['consultation_request','intent_model','intent_validation','langgraph_nodes','query_metrics','legacy_tools'],privacy:'Masks contact details and secrets; excludes resume files and reasoning_content. Trace text is stored in the selected LangSmith region.'};
}
function clientFor(c){
  const key=JSON.stringify(c);
  if(key!==cachedClientKey){
    client=new Client({apiUrl:c.endpoint,apiKey:c.apiKey,workspaceId:c.workspaceId||undefined,timeout_ms:2500,callerOptions:{maxRetries:0},autoBatchTracing:true,blockOnRootRunFinalization:false,maxIngestMemoryBytes:8*1024*1024,anonymizer:scrubTrace,omitTracedRuntimeInfo:true});cachedClientKey=key;
  }
  return client;
}
export function currentTraceHeaders(){try{return getCurrentRunTree().toHeaders();}catch{return null;}}
async function tracedOperation(name,inputs,operation,{runType='chain',metadata={}}={}){
  const c=requests.getStore()?.config||await tracingConfig();
  if(!c.enabled)return operation();
  let wrapped,started=false,result,businessError;
  try{wrapped=traceable(async()=>{started=true;try{return result=await operation();}catch(e){businessError=e;throw e;}},{name,run_type:runType,project_name:c.project,client:clientFor(c),tracingEnabled:true,metadata:scrubTrace(metadata),processInputs:()=>scrubTrace(inputs),processOutputs:value=>scrubTrace(value?.usage?.prompt_tokens!=null?{...value,usage_metadata:{input_tokens:value.usage.prompt_tokens,output_tokens:value.usage.completion_tokens,total_tokens:value.usage.total_tokens??value.usage.prompt_tokens+value.usage.completion_tokens}}:value),on_end:run=>{
    const d=run.outputs?.diagnostic;
    if(d?.reason&&d.reason!=='ambiguous')run.error=`intent_validation: ${d.reason}`;
    if(run.error)run.error=scrubTrace(run.error);
  }});}catch{return operation();}
  // Never retry the business operation if it throws: tracing must not duplicate side effects.
  try{return await wrapped();}catch(error){if(businessError)throw businessError;if(started)return result;return operation();}
}
export function observeRequest(body){
  const ctx=requests.getStore();if(!ctx)return;
  const session=body.conversationId||null;
  ctx.inputs=scrubTrace({message:body.resume||body.attachment||/^\s*(?:简历|履历)\s*[:：]/.test(body.message||'')?'[resume attachment omitted]':body.message,conversation_id:session,edit_turn_id:body.editTurnId});
  try{const tree=getCurrentRunTree();tree.extra={...tree.extra,metadata:{...tree.extra?.metadata,...(session?{thread_id:session,session_id:session}:{}),request_id:ctx.requestId}};}catch{}
}
export function observeResponse(value){const ctx=requests.getStore();if(!ctx)return;ctx.output=scrubTrace(value);if(value?.conversationId){ctx.inputs.conversation_id=value.conversationId;try{const tree=getCurrentRunTree();tree.extra={...tree.extra,metadata:{...tree.extra?.metadata,thread_id:value.conversationId,session_id:value.conversationId}};}catch{}}}
function tracedHandler(handler){return async(req,res,pathname)=>{
  if(req.method!=='POST'||pathname!=='/api/assistant/chat')return handler(req,res,pathname);
  const config=await tracingConfig();if(!config.enabled)return handler(req,res,pathname);
  const ctx={config,requestId:diagnosticRequestId()||randomUUID(),inputs:{},output:null};
  return requests.run(ctx,()=>traceable(async()=>{
    const handled=await handler(req,res,pathname);
    return {handled,http_status:res.statusCode,turn:ctx.output};
  },{name:'job_consultation',project_name:config.project,client:clientFor(config),tracingEnabled:true,metadata:{request_id:ctx.requestId},processInputs:()=>({path:pathname}),processOutputs:scrubTrace,on_end:run=>{
    run.inputs=ctx.inputs;
    const diagnostic=ctx.output?.intent_recognition;
    if(res.statusCode>=400||ctx.output?.error||diagnostic?.reason==='conflicting_route')run.error=scrubTrace(ctx.output?.error||diagnostic?.reason||`http_${res.statusCode}`);
    try{res.setHeader('x-langsmith-trace-id',run.trace_id);}catch{}
  }})().then(result=>result.handled));
};}
export async function flushTracing(){if(client)await client.awaitPendingTraceBatches();}

export function traceOperation(name,inputs,operation,options){return diagnosticStage(name,()=>tracedOperation(name,inputs,operation,options));}
export function observedHandler(handler){const traced=tracedHandler(handler);return (req,res,pathname)=>req.method==='POST'&&pathname==='/api/assistant/chat'?diagnosedRequest(res,()=>traced(req,res,pathname)):traced(req,res,pathname);}
