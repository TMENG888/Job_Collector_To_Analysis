import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createCareerWorkspace,workspaceIntent} from './career_workspace.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createChatAgent} from './job_assistant_chat.mjs';
import {reviseConversation} from './assistant_message_revision.mjs';
import {createCollectionControl} from './job_assistant_collection.mjs';

test('missing personal material stops before checking absent classifiers or preparing training',async()=>{
 const f=await fixture();let probes=0;
 const service=createCareerWorkspace({...f.options,trainingReadiness:async()=>{probes++;throw Error('must not probe');}});
 const result=await service.prepare({operation:'matching',role:'未知方向'},{});
 assert.equal(result.status,'clarification');assert.match(result.message,/上传简历/);assert.equal(probes,0);assert.equal(result.action,undefined);
});

test('missing matching direction appends training card after supported direction and reuses pending confirmation',async()=>{
 const f=await fixture(),service=createCareerWorkspace({...f.options,trainingReadiness:async()=>({usable:700,candidates:180,sufficient:true})});
 const body={message:'爬虫和智能体哪个适合我，也看看差距',resume:'我使用Python和Playwright开发采集项目，编写过LangGraph工具调用原型。'.repeat(2)},semantic={workspace_operation:'matching',workspace_roles:['爬虫','智能体开发']};
 const turn=await service.run(body,semantic);
 assert.equal(turn.result.action.operation,'matching');assert.equal(turn.result.additionalActions[0].operation,'training');
 assert.ok(turn.answer.indexOf('解析简历')<turn.answer.indexOf('接下来需要补齐'));
 assert.match(turn.answer,/疑似数据 180 条，已达标/);assert.match(turn.answer,/请确认训练/);assert.doesNotMatch(turn.answer,/700|0\.36|TextCNN/);assert.equal(f.counters().trains,0);assert.equal(f.counters().starts,0);
 assert.ok(!turn.result.gaps?.some(g=>g.title==='智能体开发 · 待准备训练'));
 assert.doesNotMatch(turn.answer,/至少|固定样本|标注准入|125|143|500/);
 const trainId=turn.result.additionalActions[0].id;
 await service.decide({conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'});
 f.options.matching.result=async()=>({version:'resume-bm25-skills-v1',jobs:[{key:'a',rank:1,job_name:'智能体岗位',company:'测试公司'}],coverage:{}});
 const read=await service.run({conversationId:turn.conversationId,message:'这两个方向结果怎么样？'},{workspace_operation:'matching_read'});
 assert.match(read.answer,/测试公司/);assert.equal(read.result.action,undefined);assert.equal(f.counters().trains,0);
 assert.equal((await f.repository.read(turn.conversationId)).state.workspace.actions.find(a=>a.id===trainId).status,'pending');
 const saved=await f.repository.read(turn.conversationId);assert.match(saved.state.workspace.pendingResume,/Playwright/);
});

test('insufficient matching pool prepares real collection cards, retains all missing roles and never starts crawling',async()=>{
 const f=await fixture();let writes=0;
 const collection=createCollectionControl({baseUrl:'http://127.0.0.1:8789',storageDir:base,getCities:()=>['北京','深圳'],fetcher:async()=>{writes++;throw Error('must not execute');}});
 const service=createCareerWorkspace({...f.options,trainingReadiness:async()=>({usable:300,candidates:12,sufficient:false,needsCollection:true}),collectionControl:collection});
 const turn=await service.run({message:'爬虫和前端都看看',resume:'使用Python进行网页采集和自动化处理，做过前端页面开发项目。'.repeat(2)},{workspace_operation:'matching',workspace_roles:['爬虫','前端开发']});
 assert.equal(turn.result.mode,'collection');assert.equal(turn.result.action?.action,'create_start');assert.equal(turn.result.additionalActions.length,1);
 assert.match(turn.answer,/确认补充采集/);assert.equal(writes,0);assert.equal(f.counters().trains,0);
 const saved=await f.repository.read(turn.conversationId);assert.equal(saved.state.actions.filter(a=>a.status==='pending').length,2);
 assert.ok(!JSON.stringify(turn.result.action).includes('做过前端页面'));
});

test('preflight or card preparation failures preserve ready matching and do not claim insufficient data',async()=>{
 const f=await fixture(),service=createCareerWorkspace({...f.options,trainingReadiness:async()=>{throw Error('read unavailable');}});
 const turn=await service.run({message:'爬虫和智能体都试试',resume:'Python开发采集程序和智能体项目，负责接口与部署。'.repeat(3)},{workspace_operation:'matching',workspace_roles:['爬虫','智能体开发']});
 assert.equal(turn.result.action.operation,'matching');assert.match(turn.answer,/尚未完成训练数据检查/);assert.doesNotMatch(turn.answer,/初筛候选或可用正文不足/);
 assert.equal(f.counters().trains,0);
});

const base=process.env.CAREER_TEST_ROOT||'E:/Codex/temp/20261122-career-agent';
async function fixture(){
  const directory=await fs.mkdtemp(path.join(await fs.mkdir(base,{recursive:true}).then(()=>base),'sessions-'));
  const repository=createAssistantSessionStore(directory,{protect:async(_mode,text)=>text});
  let starts=0,trains=0,analyses=0;const runs=[],jobs=[];
  const options={repository,catalog:async()=>({roles:[{role:'智能体开发',status:'ready'},{role:'前端开发',status:'rejected'}]}),rows:async()=>5000,
    quality:async({reportId}={})=>({id:reportId||'quality-1',total:100,problemJobs:20,usable:{body:80}}),
    startAnalysis:async()=>{analyses++;return {status:'completed',reused:true};},analysisSelection:async()=>({state:{status:'completed'},snapshot:{snapshotKey:'snapshot-v1',reusable:true}}),analysisReport:async key=>({key}),
    matching:{async start(body){starts++;assert.equal(body.shareConfirmed,true);const run={id:'matching-'+starts,sessionId:'root-'+starts,status:'profiling',message:'解析中'};runs.unshift(run);return run;},async message(body){starts++;const parent=runs.find(r=>r.id===body.id);assert.ok(parent);const run={...parent,id:'matching-'+starts,status:'matching'};runs.unshift(run);return run;},async status(){return {runs};},async conversation(id){return {run:runs.find(r=>r.id===id),profile:{skills:[{name:'Python',evidence:'使用Python'}]},profileRevision:2};},async result(id){return {jobs:[],run:runs.find(r=>r.id===id)};}},
    training:{async enqueue(body){assert.equal(body.inputFile,'kb://all');const job={id:'train-1',role:body.role,status:'queued'};jobs.push(job);return job;},async start(id,body){trains++;assert.equal(body.confirmed,true);const job=jobs.find(j=>j.id===id);job.status='labeling';return job;},async list(){return {jobs};}}};
  return {repository,options,service:createCareerWorkspace(options),runs,counters:()=>({starts,trains,analyses}),directory};
}

test('explicit commands route, feature questions and ordinary job questions remain with model',()=>{
  assert.equal(workspaceIntent('为什么人才画像为空'),null);
  assert.equal(workspaceIntent('智能体开发面试问什么'),null);
  assert.equal(workspaceIntent('查看数据质量报告'),'quality');
  assert.equal(workspaceIntent('生成智能体开发岗位洞察'),'analysis');
  assert.equal(workspaceIntent('训练数据安全分类器'),'training');
});

test('matching followups use saved coverage, honor top count, filter after ranking and release cities',async()=>{
 const f=await fixture(),first=await f.service.run({message:'匹配智能体开发岗位',resume:'使用Python和LangGraph实现接口及工具调用原型，负责部署。'.repeat(2)});
 await f.service.decide({conversationId:first.conversationId,actionId:first.result.action.id,decision:'confirm'});
 const coverage=met=>({version:'jd-requirement-coverage-v1',complete:true,items:[0,1].map(i=>({id:'r'+i,requirement:'接口'+i,jd_evidence:'负责接口开发',optional:false,status:i<met?'met':'not_evidenced',resume_evidence:i<met?'使用Python':'',reason:'核对'}))});
 f.options.matching.result=async()=>({jobs:[{key:'a',job_name:'岗位甲',rank:1,city:'广州',company:'甲'},{key:'b',job_name:'岗位乙',rank:2,city:'深圳',company:'乙'},{key:'c',job_name:'岗位丙',rank:3,city:'北京',company:'丙'}],coverage:{a:coverage(1),b:coverage(2)}});
 const semantic={workspace_operation:'matching_read',workspace_roles:['智能体开发'],workspace_count:2};
 const top=await f.service.run({conversationId:first.conversationId,message:'再挑两家更适合我的'},semantic);
 assert.ok(top.answer.indexOf('岗位乙')<top.answer.indexOf('岗位甲'));assert.equal((top.answer.match(/\*\*\d\./g)||[]).length,2);assert.match(top.answer,/不代表不会/);
 const city=await f.service.run({conversationId:first.conversationId,message:'只看深圳'},{...semantic,workspace_filters:{city:['深圳市']}});assert.match(city.answer,/过滤后 1 条/);assert.match(city.answer,/岗位乙/);
 const national=await f.service.run({conversationId:first.conversationId,message:'地点不限'},{...semantic,workspace_filters:{city:[],province:[]}});assert.match(national.answer,/过滤后 3 条/);assert.equal(f.counters().starts,1);
});
test('paid workflows prepare only, persist through restart, and confirmation cannot replay',async()=>{
  const f=await fixture();const turn=await f.service.run({message:'训练数据安全分类器'}, {route:'career',workspace_operation:'training',training_intent:{operation:'prepare',role:'数据安全'}});assert.equal(turn.result.action.role,'数据安全');assert.equal(f.counters().trains,0);
  const restarted=createCareerWorkspace(f.options),payload={conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'};
  await restarted.decide(payload);await restarted.decide(payload);assert.equal(f.counters().trains,1);
  const status=await restarted.status(turn.conversationId);assert.equal(status.artifacts[0].status,'labeling');
});
test('pre-start training failure retries the same job, survives reload and cannot replay paid execution',async()=>{
 const f=await fixture(),start=f.options.training.start;let configured=false;
 f.options.training.start=async(...args)=>{if(!configured)throw Error('请先配置Qwen标注密钥');return start(...args);};
 const turn=await f.service.run({message:'训练数据安全分类器'}, {route:'career',workspace_operation:'training',training_intent:{operation:'prepare',role:'数据安全'}}),payload={conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'};
 const failed=await f.service.decide(payload);assert.equal(failed.result.status,'failed');assert.match(failed.answer,/尚未启动.*Qwen/);assert.equal(f.counters().trains,0);
 const reload=createCareerWorkspace(f.options);assert.equal((await reload.status(turn.conversationId)).actions[0].retryable,true);
 configured=true;await reload.decide({...payload,decision:'retry'});await reload.decide(payload);
 assert.equal(f.counters().trains,1);assert.equal((await f.options.training.list()).jobs.length,1);
 await assert.rejects(()=>reload.decide({...payload,decision:'retry'}),/仅允许重试/);
});

test('uncertain training submission cannot retry a job that has already started',async()=>{
 const f=await fixture();f.options.training.start=async id=>{const job=(await f.options.training.list()).jobs.find(j=>j.id===id);Object.assign(job,{status:'labeling',confirmedAt:'2026-11-24',runId:'paid-run'});throw Error('提交响应丢失');};
 const turn=await f.service.run({message:'训练数据安全分类器'}, {route:'career',workspace_operation:'training',training_intent:{operation:'prepare',role:'数据安全'}}),payload={conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'};
 await f.service.decide(payload);assert.equal((await f.service.status(turn.conversationId)).actions[0].retryable,false);
 await assert.rejects(()=>f.service.decide({...payload,decision:'retry'}),/仅允许重试/);
 assert.equal((await f.options.training.list()).jobs.length,1);
});

test('missing role retains uploaded resume privately until role is selected',async()=>{
  const f=await fixture(),resume='拥有Python开发技能，承担智能体项目设计、开发和部署。'.repeat(3);
  const first=await f.service.run({message:'请匹配这份简历',resume});assert.equal(first.result.status,'clarification');assert.ok(!JSON.stringify(first).includes(resume));
  const next=await f.service.run({conversationId:first.conversationId,message:'匹配智能体开发岗位'});assert.equal(next.result.action.role,'智能体开发');assert.ok(!JSON.stringify(next).includes(resume));
  await f.service.decide({conversationId:first.conversationId,actionId:next.result.action.id,decision:'confirm'});assert.equal(f.counters().starts,1);
  const status=await f.service.status(first.conversationId);assert.equal(status.matchingId,'matching-1');
});
test('profiles and artifacts are isolated by conversation, pending work can be cancelled',async()=>{
  const f=await fixture();const a=await f.service.run({message:'训练数据安全分类器'}, {route:'career',workspace_operation:'training',training_intent:{operation:'prepare',role:'数据安全'}}),b=await f.service.run({message:'查看数据质量报告'});
  await assert.rejects(()=>f.service.decide({conversationId:b.conversationId,actionId:a.result.action.id,decision:'confirm'}),/不属于/);
  await assert.rejects(()=>f.service.artifact({conversationId:a.conversationId,id:b.result.artifact.id}),/不属于/);
  await f.service.decide({conversationId:a.conversationId,actionId:a.result.action.id,decision:'cancel'});assert.equal(f.counters().trains,0);
  assert.equal((await f.service.status(a.conversationId)).artifacts.length,0);
});
test('missing classifier produces actionable gap, analysis can run alongside training',async()=>{
  const f=await fixture(),missing=await f.service.run({message:'生成数据安全岗位洞察'});assert.equal(missing.result.gaps[0].code,'classifier_missing');assert.equal(f.counters().analyses,0);
  const train=await f.service.run({message:'训练数据安全分类器'}, {route:'career',workspace_operation:'training',training_intent:{operation:'prepare',role:'数据安全'}});await f.service.decide({conversationId:train.conversationId,actionId:train.result.action.id,decision:'confirm'});
  const analysis=await f.service.run({message:'生成智能体开发岗位洞察',conversationId:train.conversationId});assert.equal(analysis.result.message,'已复用同一分类器版本的分析快照。');
  const status=await f.service.status(train.conversationId);assert.equal(status.artifacts.length,2);assert.equal(status.artifacts.find(a=>a.kind==='training').status,'labeling');
});
test('ordinary assistant turns preserve workspace references; editing does not undo running work',async()=>{
  const f=await fixture(),first=await f.service.run({message:'查看数据质量报告'});
  const agent=createChatAgent({repository:f.repository});
  await agent.run({report:{knowledge:true,role:'智能体开发',roles:['智能体开发']},jobs:[],skills:[]},{message:'查看岗位库',conversationId:first.conversationId,useModel:false});agent.close();
  const record=await f.repository.read(first.conversationId);assert.equal(record.state.workspace.artifacts[0].id,first.result.artifact.id);
  const edited=reviseConversation(record,{editTurnId:record.turns[0].turn.turnId,expectedSessionUpdated:record.updated});assert.equal(edited.state.workspace.artifacts[0].id,first.result.artifact.id);
});
test('profile supplements reuse the linked matching session and polling restores the latest revision',async()=>{
  const f=await fixture(),turn=await f.service.run({message:'匹配智能体开发岗位',resume:'Python开发智能体系统经验，负责设计和部署。'.repeat(4)});
  await f.service.decide({conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'});
  const next=await f.service.run({message:'补充我使用Docker部署过项目',conversationId:turn.conversationId});await f.service.decide({conversationId:turn.conversationId,actionId:next.result.action.id,decision:'confirm'});
  const s=await f.service.status(turn.conversationId);assert.equal(s.matchingId,'matching-2');const data=await f.service.artifact({conversationId:turn.conversationId,id:s.artifacts[0].id,kind:'profile'});assert.equal(data.memory.profileRevision,2);
});
test('model can prepare the same durable workflow through the tool loop without executing it',async()=>{
  const f=await fixture();let calls=0;
  const agent=createChatAgent({repository:f.repository,workspace:f.service,getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'not-a-real-key'}),fetcher:async(_url,options)=>{
    const input=JSON.parse(options.body);calls++;
    if(calls===1){assert.ok(!input.tools.some(t=>t.function.name==='career_workspace'));return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:'handoff',type:'function',function:{name:'request_capability_handoff',arguments:JSON.stringify({target:'training',reason:'需要分类器训练方案',missing_information:[]})}}]}}]});}
    assert.ok(input.tools.some(t=>t.function.name==='career_workspace'));
    return Response.json({choices:[calls===2?{finish_reason:'tool_calls',message:{tool_calls:[{id:'workspace-1',type:'function',function:{name:'career_workspace',arguments:JSON.stringify({operation:'training',role:'数据安全'})}}]}}:{finish_reason:'stop',message:{content:'已准备训练方案，等待确认。'}}]});
  }});
  try{const turn=await agent.run({report:{knowledge:true,role:'智能体开发',roles:['智能体开发']},jobs:[],skills:[]},{message:'为我准备一个新的分类任务'});assert.equal(turn.result.mode,'workspace');assert.equal(turn.result.action.role,'数据安全');assert.equal(f.counters().trains,0);const saved=await f.repository.read(turn.conversationId);assert.equal(saved.state.workspace.actions.length,1);assert.ok(turn.trace.some(t=>t.tool==='career_workspace'));}
  finally{agent.close();}
});

test('training totals include schema and label usage; insufficient samples are not shown as running',async()=>{
  const f=await fixture(),turn=await f.service.run({message:'训练数据安全分类器'}, {route:'career',workspace_operation:'training',training_intent:{operation:'prepare',role:'数据安全'}});
  await f.service.decide({conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'});
  const job=(await f.options.training.list()).jobs[0];Object.assign(job,{status:'needs_samples',schemaUsage:{input:100,output:20,estimate:.01},labelUsage:{input:200,output:50,estimate:.02,unknown:1}});
  const status=await f.service.status(turn.conversationId);assert.equal(status.running,0);assert.deepEqual(status.artifacts[0].run.operationUsage,{input:300,output:70,estimate:.03,unknown:1});
});

test('accepted training stays active through preparation and becomes complete only after publication',async()=>{
  const f=await fixture(),turn=await f.service.run({message:'训练数据安全分类器'}, {route:'career',workspace_operation:'training',training_intent:{operation:'prepare',role:'数据安全'}});
  await f.service.decide({conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'});
  const job=(await f.options.training.list()).jobs[0];Object.assign(job,{status:'completed',eligible:true});
  let data={status:'preparing',preparation:{status:'classifying',progress:{done:200,total:1000},message:'岗位分类 200/1000'}};
  const service=createCareerWorkspace({...f.options,queryReadiness:async()=>data});
  const preparing=await service.status(turn.conversationId);assert.equal(preparing.running,1);assert.equal(preparing.artifacts[0].status,'classifying');assert.equal(preparing.artifacts[0].run.progress.done,200);
  data={status:'preparation_failed',error:'模拟准备失败'};const failed=await service.status(turn.conversationId);assert.equal(failed.running,0);assert.equal(failed.artifacts[0].status,'data_failed');assert.match(failed.artifacts[0].message,/模拟准备失败/);
  data={status:'ready',publication:{included:120}};const ready=await service.status(turn.conversationId);assert.equal(ready.running,0);assert.equal(ready.artifacts[0].status,'completed');assert.match(ready.artifacts[0].message,/可查询.*120/);
});

test('assessment validates exact session job keys and latest profile is restored after workspace restart',async()=>{
  const f=await fixture(),turn=await f.service.run({message:'匹配智能体开发岗位',resume:'Python开发智能体，负责项目设计、开发和上线。'.repeat(4)});
  await f.service.decide({conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'});
  let assessed=null;f.options.matching.result=async()=>({jobs:[{key:'a'},{key:'b'}]});f.options.matching.assess=async body=>{assessed=body;return {id:'assessment-1'};};
  const restarted=createCareerWorkspace(f.options);await assert.rejects(()=>restarted.propose({conversationId:turn.conversationId,keys:['foreign']}),/本会话/);
  const prepared=await restarted.propose({conversationId:turn.conversationId,keys:['b']});assert.equal(assessed,null);
  await restarted.decide({conversationId:turn.conversationId,actionId:prepared.result.action.id,decision:'confirm'});assert.deepEqual(assessed.keys,['b']);assert.equal(assessed.shareConfirmed,true);
  const record=await f.repository.read(turn.conversationId);assert.match(await restarted.profileContext(record.state),/Python/);
});

test('panel training controls bind the selected artifact rather than the latest task',async()=>{
 const f=await fixture(),turn=await f.service.run({message:'训练数据安全分类器'}, {route:'career',workspace_operation:'training',training_intent:{operation:'prepare',role:'数据安全'}});
 await f.service.decide({conversationId:turn.conversationId,actionId:turn.result.action.id,decision:'confirm'});
 const record=await f.repository.read(turn.conversationId),selected=record.state.workspace.artifacts[0];
 record.state.workspace.artifacts.unshift({id:'newer-training',kind:'training',role:'爬虫',jobId:'different-job'});await f.repository.write(record);
 const prepared=await f.service.propose({conversationId:turn.conversationId,operation:'resume_training',artifactId:selected.id});
 assert.equal(prepared.result.action.role,'数据安全');
 assert.equal(prepared.result.action.jobId,selected.jobId);
 const saved=await f.repository.read(turn.conversationId),action=saved.state.workspace.actions.find(a=>a.id===prepared.result.action.id);assert.equal(action.payload.id,selected.jobId);assert.equal(action.status,'pending');assert.equal(f.counters().trains,1);
 await assert.rejects(()=>f.service.propose({conversationId:turn.conversationId,operation:'resume_training',artifactId:'foreign'}),/不属于/);
 await assert.rejects(()=>f.service.propose({conversationId:turn.conversationId,operation:'delete_classifier',artifactId:selected.id}),/不支持/);
 const cancelled=await f.service.decide({conversationId:turn.conversationId,actionId:prepared.result.action.id,decision:'cancel'});
 assert.equal(cancelled.result.action.jobId,selected.jobId,'identity survives payload removal');
 const restored=await createCareerWorkspace(f.options).status(turn.conversationId);
 assert.equal(restored.actions.find(a=>a.id===prepared.result.action.id).jobId,selected.jobId);
});
