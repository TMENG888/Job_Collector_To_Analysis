import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {tracingConfig,currentTraceHeaders,traceOperation} from './assistant_observability.mjs';
export async function runInsightGraph(plan,handlers,options={}){
  return traceOperation('insight_dispatch',{plan},()=>runGraph(plan,handlers,options));
}
async function runGraph(plan,handlers,{signal,controller=new AbortController(),timeoutMs=120000,python=process.env.JOB_GRAPH_PYTHON||'E:/Codex/work/job-fastapi/venv/Scripts/python.exe',emit=()=>{},graphScript=new URL('./insight-query-graph.py',import.meta.url)}={}){
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw Error('图执行时限无效');
  signal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  signal.throwIfAborted();
  const tracing=await tracingConfig(),parent=currentTraceHeaders();
  if(!fs.existsSync(python))throw Error('LangGraph Python环境不可用，请配置JOB_GRAPH_PYTHON');
  return new Promise((resolve,reject)=>{
    const child=spawn(python,['-B',fileURLToPath(graphScript)],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1',LANGCHAIN_TRACING_V2:'false',LANGSMITH_TRACING:'false'}});
    let settled=false,errors='',chain=Promise.resolve();
    const finish=(error,value,drain=false)=>{if(settled)return;settled=true;signal?.removeEventListener('abort',abort);clearTimeout(timer);if(error)controller.abort(error);child.stdin.end();if(error&&!drain)child.kill();else{const flushTimeout=setTimeout(()=>child.kill(),5000);flushTimeout.unref();child.once('close',()=>clearTimeout(flushTimeout));}error?reject(error):resolve(value);};
    const abort=()=>finish(signal.reason||Error('请求已取消'));
    const timer=setTimeout(()=>finish(Error('LangGraph查询超时，已取消后续处理')),timeoutMs);timer.unref();
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
    child.stderr.on('data',data=>{errors=(errors+data).slice(-2000);});
    child.on('error',error=>finish(error));
    const lines=createInterface({input:child.stdout});
    lines.on('line',line=>{chain=chain.then(async()=>{
      if(settled)return;
      const item=JSON.parse(line);
      if(item.error){finish(Error(item.error),null,true);return;}
      if(item.done){finish(null,item.done);return;}
      if(!Object.hasOwn(handlers,item.call))throw Error('未知图节点');
      emit({type:'phase',phase:item.call,message:((plan.queries?.length&&plan.queries.every(q=>q.metric==='interviews')?{select_roles:'正在核对面经岗位范围',check_readiness:'正在检查已采集的面经资料',query_metrics:'正在召回相关面经原题',compose_answer:'正在整合面试题并安排备考优先级',validate_evidence:'正在核对原题及来源引用'}:{})[item.call]||({select_roles:'正在根据咨询目标选择对应分类器',query_catalog:'正在读取分类器与已发布岗位目录',read_profile:'正在读取当前人才画像',match_jobs:'正在寻找符合目标方向的岗位',verify_jobs:'正在核对岗位要求与个人经历',query_market:'正在补充相关市场数据',validate_plan:'正在核对各子问题的查询范围',check_readiness:'正在检查分类器和岗位数据',check_related_tasks:'正在核对关联采集与训练任务的实时状态',query_metrics:'正在查询已准备的岗位数据',prepare_gap:'正在准备补充数据方案',compose_answer:'正在组织图文回答',validate_evidence:'正在核对图表与文字依据'})[item.call])});
      try{const value=await handlers[item.call](item.payload,{signal});if(!settled)child.stdin.write(JSON.stringify({value})+'\n');}
      catch(error){if(!settled)child.stdin.write(JSON.stringify({error:String(error.message||error)})+'\n');}
    }).catch(error=>finish(error));});
    child.on('close',code=>{chain.then(()=>{if(!settled)finish(Error(`LangGraph未完成（${code}）：${errors.slice(-300)}`));});});
    child.stdin.on('error',error=>{if(!settled)finish(error);});
    child.stdin.write(JSON.stringify({plan,tracing:tracing.enabled?{...tracing,parent}:null})+'\n');
  });
}
