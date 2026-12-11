import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {gunzipSync} from 'node:zlib';
import {traceOperation,flushTracing,scrubTrace,tracingConfig,observedHandler,observeRequest,observeResponse} from './assistant_observability.mjs';
import {runInsightGraph} from './insight-query-graph.mjs';
import {recognizeAssistantIntent} from './job_assistant_intent_api.mjs';

test('LangSmith: cross-process graph, invalid intent, redaction, disable, and business errors',async()=>{
  const posts=[];
  const server=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    let bytes=Buffer.concat(chunks);if(req.headers['content-encoding']==='gzip')bytes=gunzipSync(bytes);
    if(req.method!=='GET')posts.push({path:req.url,body:bytes.toString()});
    res.setHeader('content-type','application/json');res.end(req.url==='/info'?JSON.stringify({version:'0.1.0',batch_ingest_config:{use_multipart_endpoint:false,size_limit:100,scale_up_qsize_trigger:1000,scale_up_nthreads_limit:4,scale_down_nempty_trigger:4}}):'{}');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const before={...process.env};
  process.env.LANGSMITH_TRACING='true';process.env.LANGSMITH_ENDPOINT=`http://127.0.0.1:${server.address().port}`;
  process.env.LANGSMITH_API_KEY='lsv2_test_local_only';process.env.LANGSMITH_PROJECT='local-observability-test';
  try{
    const plan={role:'爬虫/数据采集',queries:[{id:'q1',metric:'salary',filters:{city:['广州']}}]};
    const order=[];const handler=observedHandler(async()=>{
      observeRequest({conversationId:'test-session',message:'广州工资 a@example.com 13800138000'});
      const result=await runInsightGraph(plan,{
        validate_plan:p=>{order.push('validate_plan');return p;},select_roles:p=>p,check_readiness:()=>({status:'ready'}),
        query_metrics:()=>[{id:'q1',median:23.5}],compose_answer:s=>({answer:'23.5K',evidence:s.evidence}),validate_evidence:r=>r
      });observeResponse(result);return true;
    });
    const fakeRes={statusCode:200,setHeader(){}};
    assert.equal(await handler({method:'POST'},fakeRes,'/api/assistant/chat'),true);
    assert.deepEqual(order,['validate_plan']);
    const invalid=await recognizeAssistantIntent({message:'两个城市分别的薪资是多少呢',env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'deepseek-flash',JOB_ASSISTANT_API_KEY:'sk-not-sent-to-tracing'},fetcher:async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({route:'career',action:'resume',subject:'',question:''})},finish_reason:'stop'}],usage:{prompt_tokens:12,completion_tokens:8}}),{headers:{'content-type':'application/json'}})});
    assert.equal(invalid.diagnostic.reason,'conflicting_route');
    let calls=0;await assert.rejects(()=>traceOperation('business_failure',{},()=>{calls++;throw Error('test failure');}),/test failure/);assert.equal(calls,1);
    await flushTracing();
    // Python sends its final flush independently after returning the business response.
    for(let i=0;i<30&&!posts.some(p=>p.body.includes('job_insight_graph'));i++)await new Promise(r=>setTimeout(r,100));
    const text=posts.map(p=>p.body).join('\n');
    assert.ok(text.includes('job_insight_graph'),'native Python graph must arrive');
    assert.ok(text.includes('validate_plan'));assert.ok(text.includes('validate_evidence'));
    assert.ok(text.includes('intent_model'));assert.ok(text.includes('validate_intent'));assert.ok(text.includes('conflicting_route'));
    assert.ok(!text.includes('a@example.com'));assert.ok(!text.includes('13800138000'));assert.ok(!text.includes('sk-not-sent-to-tracing'));
    const runs=posts.flatMap(p=>{try{const b=JSON.parse(p.body);return [...(b.post||[]),...(b.patch||[]),...(b.name?[b]:[])];}catch{return [];}});
    const root=runs.find(r=>r.name==='job_consultation'),graph=runs.find(r=>r.name==='job_insight_graph');
    assert.ok(root&&graph,'JSON runs captured');assert.equal(graph.trace_id,root.trace_id,'Python and JS share trace ID');
    assert.ok(graph.parent_run_id,'Python graph has parent');
    const intent=runs.find(r=>r.name==='validate_intent');assert.ok(intent);
    const updates=runs.filter(r=>r.id===intent.id);assert.ok(updates.some(r=>r.error?.includes('conflicting_route')),'validation failure is marked as error');
    process.env.LANGSMITH_TRACING='false';assert.equal((await tracingConfig()).enabled,false);
    const count=posts.length;assert.equal(await traceOperation('disabled',{},()=>42),42);await flushTracing();assert.equal(posts.length,count);
    const cleaned=scrubTrace({apiKey:'secret',resume:'resume text',prompt_tokens:20,reasoning_content:'private',text:'lsv2_secret_key sk-secret_key a@example.com'});
    assert.deepEqual(Object.keys(cleaned),['prompt_tokens','text']);assert.ok(!cleaned.text.includes('a@example.com'));
    console.log(`Verified ${runs.length} trace writes; graph and intent captured with one request trace.`);
  }finally{
    for(const key of Object.keys(process.env))if(!(key in before))delete process.env[key];Object.assign(process.env,before);
    await new Promise(r=>server.close(r));
  }
});
