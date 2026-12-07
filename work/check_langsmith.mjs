import {Client} from 'langsmith';
import {getCurrentRunTree} from 'langsmith/traceable';
import {tracingConfig,traceOperation,flushTracing} from './assistant_observability.mjs';
import {runInsightGraph} from './insight-query-graph.mjs';

if(process.argv[2])process.env.JOB_UI_DATA_DIR=process.argv[2];
const config=await tracingConfig();
if(!config.enabled){console.log(JSON.stringify({connected:false,reason:config.reason,action:'Run scripts/configure-langsmith.ps1 first.'}));process.exitCode=2;}
else{
  try{
    const client=new Client({apiUrl:config.endpoint,apiKey:config.apiKey,workspaceId:config.workspaceId||undefined,timeout_ms:5000,callerOptions:{maxRetries:0}});
    let project;
    try{project=await client.readProject({projectName:config.project});}
    catch(error){if(error.status===404||/not found|404/i.test(error.message))project=await client.createProject({projectName:config.project});else throw error;}
    let traceId;
    await traceOperation('langsmith_connection_check',{synthetic:true},async()=>{
      traceId=getCurrentRunTree().trace_id;
      return runInsightGraph({role:'连接测试',queries:[]},{validate_plan:p=>p,check_readiness:()=>({status:'ready'}),query_metrics:()=>[],compose_answer:()=>({answer:'LangSmith synthetic connection check',synthetic:true}),validate_evidence:r=>r});
    },{metadata:{synthetic:true,ls_thread_id:'connection-check'}});
    await flushTracing();
    let run;
    for(let i=0;i<8;i++){try{run=await client.readRun(traceId);break;}catch{await new Promise(r=>setTimeout(r,500));}}
    if(!run)throw Error('trace_not_visible');
    console.log(JSON.stringify({connected:true,project:config.project,project_id:project.id,trace_id:traceId,trace_url:await client.getRunUrl({run}),synthetic:true,model_calls:0}));
  }catch(error){console.log(JSON.stringify({connected:false,reason:error.message==='trace_not_visible'?'trace_not_visible':'connection_or_auth_failed',http_status:error.status||null,action:'Check region, API key permissions, workspace ID and network.'}));process.exitCode=1;}
}
