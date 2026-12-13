import fs from 'node:fs/promises';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {Session} from 'node:inspector';

const context=new AsyncLocalStorage();
let writes=Promise.resolve();
let profiling=false;
async function startProfile(ctx){
  const directory=process.env.JOB_ASSISTANT_CPU_PROFILE_DIR;
  if(!directory||profiling)return ()=>{};
  profiling=true;const session=new Session();
  const post=(method)=>new Promise((resolve,reject)=>session.post(method,(e,r)=>e?reject(e):resolve(r)));
  try{session.connect();await post('Profiler.enable');await post('Profiler.start');}
  catch{session.disconnect();profiling=false;return ()=>{};}
  return async()=>{try{const {profile}=await post('Profiler.stop');await fs.mkdir(directory,{recursive:true});await fs.writeFile(path.join(directory,ctx.id+'.cpuprofile'),JSON.stringify(profile));write(ctx,'cpu_profile_saved');}catch{}finally{session.disconnect();profiling=false;}};
}
// Allow-listed metadata only: never serialize requests, documents, results or errors.
function write(ctx,event,fields={}){
  const row={at:new Date().toISOString(),pid:process.pid,request_id:ctx.id,event,...fields};
  writes=writes.then(async()=>{
    await fs.mkdir(path.dirname(ctx.file),{recursive:true});
    const size=(await fs.stat(ctx.file).catch(()=>null))?.size||0;
    if(size>8*1024*1024){await fs.rm(ctx.file+'.1',{force:true});await fs.rename(ctx.file,ctx.file+'.1');}
    await fs.appendFile(ctx.file,JSON.stringify(row)+'\n');
  }).catch(()=>{});
}
export const diagnosticRequestId=()=>context.getStore()?.id;
export async function diagnosticStage(stage,operation){
  const ctx=context.getStore();if(!ctx)return operation();
  const id=++ctx.sequence,start=performance.now(),cpu=process.cpuUsage();
  ctx.active.set(id,{stage,start});write(ctx,'stage_start',{stage,span:id});
  try{const result=await operation();write(ctx,'stage_end',{stage,span:id,ms:Math.round(performance.now()-start),process_cpu_ms:Math.round((process.cpuUsage(cpu).user+process.cpuUsage(cpu).system)/1000)});return result;}
  catch(error){write(ctx,'stage_error',{stage,span:id,ms:Math.round(performance.now()-start),error_type:String(error?.name||'Error').slice(0,60)});throw error;}
  finally{ctx.active.delete(id);}
}
export async function diagnosedRequest(res,operation){
  const ctx={id:randomUUID(),sequence:0,active:new Map(),file:process.env.JOB_ASSISTANT_DIAGNOSTIC_LOG||path.join(process.env.JOB_API_RUNTIME||process.env.JOB_UI_DATA_DIR||path.resolve('ui_data'),'assistant-diagnostics.jsonl')};
  return context.run(ctx,async()=>{
    res.setHeader('x-assistant-request-id',ctx.id);
    const started=performance.now();let last=started,cpu=process.cpuUsage();
    write(ctx,'request_start');
    const stopProfile=await startProfile(ctx);
    const timer=setInterval(()=>{const now=performance.now(),used=process.cpuUsage(cpu);write(ctx,'heartbeat',{ms:Math.round(now-started),event_loop_lag_ms:Math.max(0,Math.round(now-last-5000)),process_cpu_ms:Math.round((used.user+used.system)/1000),rss_mb:Math.round(process.memoryUsage().rss/1048576),active:[...ctx.active.values()].map(s=>({stage:s.stage,ms:Math.round(now-s.start)}))});last=now;cpu=process.cpuUsage();},5000);timer.unref();
    try{return await operation();}
    finally{clearInterval(timer);write(ctx,'request_end',{ms:Math.round(performance.now()-started),status:res.statusCode,pending_stages:[...ctx.active.values()].map(s=>s.stage)});await stopProfile();}
  });
}
export async function flushDiagnostics(){await writes;}
