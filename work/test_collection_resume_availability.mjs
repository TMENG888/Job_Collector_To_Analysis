import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCollectionIntent,authorizeCollectionAction} from './job_assistant_collection_intent.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {createCollectionControl,collectionOnlyIndex} from './job_assistant_collection.mjs';
import {createChatAgent} from './job_assistant_chat.mjs';
import {renderCollectionDashboard} from '../job_collector_ui/public/collection-dashboard.js';

test('semantic read stays read and clarification is not overridden by legacy phrase rules',async()=>{
 const exact='数据标注任务还能续爬吗';
 for(const text of [exact,'数据标注任务还能继续爬吗','这个任务可以继续采集吗']){
  assert.equal(parseCollectionIntent(text).reason_code,'resume_availability');
  assert.equal(authorizeCollectionAction(text,'resume').ok,false);
  assert.equal(validateRecognizedIntent({route:'collection',action:'read'},{message:text}).collectionIntent.kind,'read');
  assert.equal(validateRecognizedIntent({route:'clarify',action:'none'},{message:text}).route,'clarify');
 }
 const task={id:'data-label-task',label:'数据标注',status:'paused',currentStage:'collection',platforms:['zhaopin'],keywords:['数据标注'],metrics:{knowledgeRows:4781,candidates:4781,channelHeartbeats:{zhaopin:{state:'blocked',reason:'响应校验失败',requiresManual:false}}},interviews:{status:'blocked',candidates:312,details:293,recoverable:true,reason:'网络连接异常'}};
 const calls=[];
 const control=createCollectionControl({baseUrl:'http://127.0.0.1:8789',fetcher:async(url,options)=>{calls.push({url:String(url),options});assert.notEqual(options?.method,'POST');return Response.json(new URL(url).pathname==='/api/tasks'?{tasks:[task]}:{task});}});
 const result=await control.local(exact,{});
 assert.equal(result.task.id,task.id);assert.match(result.message,/断点续采全部平台/);assert.match(result.message,/正文已保存 293/);assert.match(result.message,/尚未启动/);assert.equal(result.action,undefined);assert.equal(calls.length,2);
 assert.equal(parseCollectionIntent('爬虫岗位薪资怎么样').domain,false);
 assert.notEqual(parseCollectionIntent('日志原文：数据标注任务还能续爬吗').reason_code,'resume_availability');
 const agent=createChatAgent({collectionControl:control,intentRecognition:true,getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'}),fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify({route:'clarify',action:'none',question:'新建还是继续？'})},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:10}})});
 try{const turn=await agent.run(collectionOnlyIndex,{message:exact});assert.equal(turn.execution,'intent-clarification');assert.equal(turn.trace.length,0);assert.ok(!turn.trace.some(t=>t.tool==='collection_prepare_action'));}finally{agent.dispose?.();}
});

test('transient channel failure exposes isolated resume; manual verification and completed channels do not',()=>{
 const format={number:v=>String(v),escapeHtml:v=>String(v??'')};
 const task={id:'t',platforms:['zhaopin'],status:'paused',metrics:{knowledgeRows:10,channelHeartbeats:{zhaopin:{state:'blocked',label:'响应校验失败',requiresManual:false}}}};
 assert.match(renderCollectionDashboard(task,format),/data-action="session-resume-zhaopin"/);
 task.metrics.channelHeartbeats.zhaopin={state:'blocked',label:'请登录',requiresManual:true};
 const manual=renderCollectionDashboard(task,format);assert.doesNotMatch(manual,/data-action="session-resume-zhaopin"/);assert.match(manual,/data-action="session-open-zhaopin"/);
 task.metrics.channelHeartbeats.zhaopin={state:'completed',label:'本轮结束',requiresManual:false};
 assert.doesNotMatch(renderCollectionDashboard(task,format),/data-action="session-resume-zhaopin"/);
});
