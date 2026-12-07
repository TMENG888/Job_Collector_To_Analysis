import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {openQueryDatabase,createInsightQueryStore} from './insight-query-store.mjs';
import {materializeRole} from './insight-query-worker.mjs';
import {createInsightQueryAgent} from './fixture-consultation-selector.mjs';
import {validateInsightResponse,evidenceBlocks,trainingPool} from './insight-query-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';
import {runInsightGraph} from './insight-query-graph.mjs';
import {PROCESSING_HASH} from './job_processing_rules.mjs';
import {createCollectionControl} from './job_assistant_collection.mjs';

const root='E:/Codex/temp/20261122-inline-query-tests';await fs.mkdir(root,{recursive:true});
const query=(id,metric='distribution',filters={})=>({id,question:id==='q1'?'各省岗位分布':'广东薪资',metric,group:metric==='salary'?'none':'province',filters});
const plan=(queries=[query('q1'),query('q2','salary',{province:['广东']})])=>({role:'数据分析',followup:false,queries,background:[]});
const raw=(id,city='深圳',salary='15-25K/月')=>({platform:'测试平台',job_id:id,job_name:'数据分析工程师',job_description:'负责Python SQL数据分析、数据质量和业务指标体系建设。'.repeat(5),company_name:'测试公司'+id,city,salary,education:'本科',experience:'1-3年'});
async function fixture(){
  const directory=await fs.mkdtemp(path.join(root,'case-')),database=path.join(directory,'source.sqlite'),filename=path.join(directory,'role-query.sqlite'),source=new DatabaseSync(database),target=openQueryDatabase(filename);
  source.exec("PRAGMA journal_mode=WAL;CREATE TABLE jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT);CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);INSERT INTO metadata VALUES('revision','1');CREATE TABLE tasks(task_id TEXT,archived INTEGER);CREATE TABLE memberships(task_id TEXT,job_key TEXT);INSERT INTO tasks VALUES('t',0)");
  for(let i=1;i<=6;i++){source.prepare('INSERT INTO jobs VALUES(?,?,?)').run('job-'+i,'hash-'+i,JSON.stringify(raw(String(i),i===6?'北京':'深圳',i===6?'30-40K/月':`${i*2}-${i*2+2}K/月`)));source.prepare('INSERT INTO memberships VALUES(?,?)').run('t','job-'+i);}
  await fs.writeFile(path.join(directory,'processing-storage.json'),JSON.stringify({directory}));
  const model={role:'数据分析',version:'v1',sha256:'sha1'};
  const repository=createAssistantSessionStore(path.join(directory,'sessions'),{protect:async(_mode,text)=>text});
  return {directory,database,filename,source,target,model,repository,close(){source.close();target.close();}};
}

test('semantic plan separates global distribution and regional salary; explicit empty filters release context',()=>{
  const p=validateQueryPlan(plan());assert.deepEqual(p.queries[0].filters,{});assert.deepEqual(p.queries[1].filters,{province:['广东']});
  assert.equal(validateQueryPlan(plan([query('q1','count')])).queries[0].metric,'distribution');
  assert.equal(validateQueryPlan(plan([{...query('q1','count'),group:'none'}])).queries[0].metric,'count');
  const previous=validateQueryPlan({...plan([query('q1','salary',{city:['广州']})]),role:'嵌入式开发'});
  assert.deepEqual(validateQueryPlan(plan(),{previous}).queries[0].filters,{});
  assert.deepEqual(validateQueryPlan({...plan([query('q1','salary',{city:[]})]),role:'嵌入式开发',followup:true},{previous}).queries[0].filters,{});
  assert.throws(()=>validateQueryPlan(plan([{...query('q1'),group:'province);DROP TABLE jobs;--'}])),/invalid_query_plan/);
  const recognized=validateRecognizedIntent({route:'career',action:'none',subject:'爬虫',question:'',plan:{...plan(),role:'爬虫/数据采集'}},{message:'爬虫岗位的省份分布和薪资'});assert.equal(recognized.route,'career');assert.ok(recognized.plan);
});

test('only new or changed bodies are classified; model versions invalidate; failed batches preserve publication',async()=>{
  const f=await fixture();try{
    let calls=0;const match=()=>{calls++;return {decision:'include'};};
    const first=materializeRole({...f,match});assert.equal(first.classified,6);
    assert.equal(materializeRole({...f,match}).reused,true);assert.equal(calls,6);
    f.source.prepare("UPDATE jobs SET content_hash='changed' WHERE job_key='job-1'").run();f.source.exec("UPDATE metadata SET value='2'");
    assert.equal(materializeRole({...f,match}).classified,1);assert.equal(calls,7);
    const before=f.target.prepare('SELECT generation FROM publications').get().generation;
    f.source.prepare("UPDATE jobs SET content_hash='changed2' WHERE job_key='job-1'").run();f.source.exec("UPDATE metadata SET value='3'");
    assert.throws(()=>materializeRole({...f,match:()=>{throw Error('bad inference');}}),/bad inference/);assert.equal(f.target.prepare('SELECT generation FROM publications').get().generation,before);
    assert.equal(materializeRole({...f,model:{...f.model,version:'v2'},match}).classified,6);
    f.source.exec("UPDATE tasks SET archived=1;UPDATE metadata SET value='4'");const archived=materializeRole({...f,model:{...f.model,version:'v2'},match});assert.equal(archived.total,0);assert.equal(archived.included,0);
  }finally{f.close();}
});

test('a source snapshot stays consistent when collection writes newer jobs during Hadoop preparation',async()=>{
  const f=await fixture(),writer=new DatabaseSync(f.database);try{
    f.source.exec('BEGIN');assert.equal(f.source.prepare("SELECT value FROM metadata WHERE key='revision'").get().value,'1');
    writer.exec("UPDATE jobs SET content_hash='newer' WHERE job_key='job-1';UPDATE metadata SET value='2'");
    const first=materializeRole({...f,ownTransaction:false,match:()=>({decision:'include'})});assert.equal(first.classified,6);assert.equal(f.target.prepare('SELECT revision FROM generations').get().revision,'1');
    f.source.exec('ROLLBACK');const second=materializeRole({...f,match:()=>({decision:'include'})});assert.equal(second.classified,1);
  }finally{writer.close();f.close();}
});

test('sufficient candidates prepare training; continuation reports failed sampling without starting or preparing new work',async()=>{
  const f=await fixture();let training=0,collecting=0,trainingStatus='queued';try{
    for(let i=10;i<510;i++){const job=raw(String(i));job.job_description+=` 独立岗位职责记录 ${i}`;f.source.prepare('INSERT INTO jobs VALUES(?,?,?)').run('job-'+i,'hash-'+i,JSON.stringify(job));f.source.prepare('INSERT INTO memberships VALUES(?,?)').run('t','job-'+i);}
    assert.equal(trainingPool(f.database,'数据分析').canPrepare,true);
    assert.equal(trainingPool(f.database,'数据分析').sufficient,false);
    assert.equal(trainingPool(f.database,'数据分析/数据分析师').canPrepare,true);
    const options={repository:f.repository,database:f.database,store:{readiness:async()=>({status:'classifier_missing',available:[]})},workspace:{prepare:async(_args,state)=>{training++;const action={id:'training-a',status:'pending',jobId:'job-run'};state.workspace={actions:[action]};return {mode:'workspace',action};},status:async()=>({artifacts:[{kind:'training',role:'数据分析',jobId:'job-run',status:trainingStatus}]})},collection:{prepare:async(args)=>{collecting++;assert.equal(args.city_scope,'all');return {mode:'collection',action:{id:'collection-a',status:'pending'}};}}};
    const agent=createInsightQueryAgent(options),turn=await agent.run({message:'数据分析省份分布'},{route:'career',plan:plan([query('q1')])});assert.equal(training,1);assert.equal(collecting,0);assert.equal(turn.result.action.status,'pending');
    const record=await f.repository.read(turn.conversationId);record.state.workspace.actions[0].status='submitted';await f.repository.write(record);trainingStatus='needs_samples';assert.equal((await agent.continuation(turn.conversationId)).ready,true);
    const next=await agent.run({conversationId:turn.conversationId,message:'继续回答原问题'},{route:'career',resume_consultation:true});assert.equal(training,1);assert.equal(collecting,0);assert.match(next.answer,/需要补充样本/);assert.equal(next.result.related_statuses[0].jobId,'job-run');
  }finally{f.close();}
});

test('training preflight counts usable bodies without using titles to claim semantic readiness',async()=>{
  const f=await fixture();try{
    const add=(key,title,description,task='t')=>{f.source.prepare('INSERT INTO jobs VALUES(?,?,?)').run(key,key,JSON.stringify({job_name:title,job_description:description}));f.source.prepare('INSERT INTO memberships VALUES(?,?)').run(task,key);};
    const jd='通过 Playwright 控制浏览器，结合大模型开发智能体任务执行和异常恢复能力。'.repeat(4);
    add('agent-1','AI应用工程师',jd);add('agent-duplicate','AI应用工程师',jd);
    add('agent-2','Agent Engineer','Build browser automation with Puppeteer and LLM driven task planning. '.repeat(3));
    add('automation','自动化测试工程师','使用 Selenium 维护浏览器自动化测试，编写测试用例与测试报告。'.repeat(5));
    add('agent-only','智能体开发工程师','负责大模型文本问答和知识库检索，维护知识问答服务与数据质量。'.repeat(5));
    f.source.prepare('INSERT INTO tasks VALUES(?,?)').run('archived',1);add('old-agent','浏览器智能体工程师',jd,'archived');
    const p=trainingPool(f.database,'浏览器自动化智能体');assert.equal(p.candidates,null);assert.equal(p.sufficient,false);assert.deepEqual(p.fields,['job_description.skills','job_description.tasks']);assert.equal(p.titleUsed,false);
    const generic=trainingPool(f.database,'新型业务方向');assert.equal(generic.candidates,null);assert.equal(generic.sufficient,false);assert.equal(generic.usable,p.usable);
  }finally{f.close();}
});

test('Hadoop mode rejects unprepared content and never silently normalizes on consultation',async()=>{
  const f=await fixture();try{assert.throws(()=>materializeRole({...f,requirePrepared:true,match:()=>({decision:'include'})}),/Hadoop/);assert.equal(f.target.prepare('SELECT count(*) n FROM publications').get().n,0);}finally{f.close();}
});

test('real collection adapter expands the suggested all-city card without executing any write',async()=>{
  const f=await fixture();let requests=0;try{
    const collection=createCollectionControl({baseUrl:'http://127.0.0.1:8789',storageDir:f.directory,getCities:()=>['北京','上海'],fetcher:async()=>{requests++;throw Error('must not request');}});
    const agent=createInsightQueryAgent({repository:f.repository,database:f.database,collection,workspace:{},store:{readiness:async()=>({status:'classifier_missing',available:[]})}});
    const turn=await agent.run({message:'数据分析岗位分布'},{route:'career',plan:plan([query('q1')])});assert.equal(turn.result.mode,'collection');assert.deepEqual(turn.result.action.config.cities,['北京','上海']);assert.equal(turn.result.action.status,'pending');assert.equal(requests,0);
    assert.ok((await f.repository.read(turn.conversationId)).state.actions.some(a=>a.id===turn.result.action.id));
  }finally{f.close();}
});

test('queries share a generation, keep individual filters, and small salary samples use average',async()=>{
  const f=await fixture();let store;try{
    materializeRole({...f,match:()=>({decision:'include'})});
    store=createInsightQueryStore({dataDir:f.directory,database:f.database,catalog:async()=>({roles:[]}),models:async()=>[]});
    const g=f.target.prepare('SELECT * FROM generations').get(),results=await store.query(validateQueryPlan(plan()),g);
    assert.equal(results[0].statistics.count,6);assert.equal(results[1].statistics.count,5);assert.equal(results[1].statistics.median,7);assert.equal(results[1].statistics.p25,5);assert.equal(results[1].statistics.p75,9);assert.equal(results[0].provenance.generation,results[1].provenance.generation);
    const one=(await store.query(validateQueryPlan(plan([query('q1','salary',{city:['北京']})])),g))[0];assert.equal(one.statistics.mean,35);assert.equal(one.statistics.median,null);assert.match(evidenceBlocks([one])[0].text,/单条样本/);
    const response={blocks:evidenceBlocks(results),evidence:results};validateInsightResponse(response);response.blocks.find(b=>b.type==='chart').items=[{name:'伪造',count:999}];assert.throws(()=>validateInsightResponse(response),/不一致/);
  }finally{store?.close();f.close();}
});

test('real LangGraph routes ready evidence through query and validation in order',async()=>{
  const seen=[],p=validateQueryPlan(plan());const response=await runInsightGraph(p,Object.fromEntries(['validate_plan','select_roles','check_readiness','query_metrics','compose_answer','prepare_gap','validate_evidence'].map(name=>[name,payload=>{seen.push(name);return ['validate_plan','select_roles'].includes(name)?payload:name==='check_readiness'?{status:'ready'}:name==='query_metrics'?[]:name==='compose_answer'?{blocks:[],evidence:[]}:payload;}])));
  assert.deepEqual(seen,['validate_plan','select_roles','check_readiness','query_metrics','compose_answer','validate_evidence']);assert.deepEqual(response.blocks,[]);
});

test('missing classifier produces collection confirmation, retains original question and can continue after restart',async()=>{
  const f=await fixture();let ready=false,prepared=0;try{
    const evidence={...plan().queries[0],role:'数据分析',items:[{name:'广东',count:6}],statistics:{count:6,salary_count:0},provenance:{generation:'g',revision:'1',prepared_at:'今天'},notice:''};
    const options={repository:f.repository,database:f.database,store:{readiness:async()=>ready?{status:'ready',publication:{}}:{status:'classifier_missing',available:['测试工程']},query:()=>[evidence]},collection:{prepare:async(_args,state)=>{prepared++;state.actions=[{id:'a',status:'pending'}];return {mode:'collection',status:'ready',action:{id:'a',status:'pending'}};}},workspace:{prepare:async()=>{throw Error('must not train');}}};
    const agent=createInsightQueryAgent(options),turn=await agent.run({message:'数据分析岗位分布'},{route:'career',plan:plan([query('q1')])});
    assert.equal(prepared,1);assert.equal(turn.result.action.status,'pending');assert.ok((await f.repository.read(turn.conversationId)).state.insightPending);
    ready=true;const restarted=createInsightQueryAgent(options);assert.equal((await restarted.continuation(turn.conversationId)).ready,true);
    const resumed=await restarted.run({conversationId:turn.conversationId,message:'继续回答原问题'},{route:'career',resume_consultation:true});assert.equal(resumed.execution,'langgraph');assert.ok(resumed.blocks.some(b=>b.type==='chart'));assert.equal((await restarted.continuation(turn.conversationId)).pending,false);
    assert.equal((await f.repository.read(turn.conversationId)).turns.length,2);
  }finally{f.close();}
});

test('HTTP intent plan bypasses entire-index loading and history preserves inline blocks',async()=>{
  const f=await fixture();let loads=0,calls=0;const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'deepseek-flash',JOB_ASSISTANT_API_KEY:'test-only-secret'};
  const evidence={...plan().queries[0],role:'数据分析',items:[{name:'广东',count:5}],statistics:{count:5,salary_count:0},provenance:{generation:'g',revision:'1',prepared_at:'今天'},notice:''};
  const agent=createInsightQueryAgent({repository:f.repository,database:f.database,store:{readiness:async()=>({status:'ready',publication:{}}),query:()=>[evidence]}});
  const handler=createAssistantHandler({load:async()=>{loads++;throw Error('must not load');}},{load:async()=>env},{repository:f.repository,insightAgent:agent,intentRecognition:true,fetcher:async()=>{calls++;return Response.json({choices:[{message:{content:JSON.stringify({route:'career',action:'none',subject:'数据分析',question:'',plan:plan([query('q1')])})},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:100}});}});
  const server=http.createServer(async(req,res)=>{await handler(req,res,new URL(req.url,'http://localhost').pathname);});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/assistant/chat`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'数据分析岗位分布'})});assert.equal(response.status,200);const turn=await response.json();assert.equal(calls,1);assert.equal(loads,0);assert.equal(turn.usage.input,100);assert.equal(turn.usage.output,100);assert.ok(turn.blocks.some(b=>b.type==='chart'));assert.deepEqual((await f.repository.read(turn.conversationId)).turns[0].turn.blocks,turn.blocks);}finally{await new Promise(resolve=>server.close(resolve));f.close();}
});
