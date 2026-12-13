import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {validateInterviewRequest,interviewDisplayLimit} from './interview-request.mjs';
import {interviewAnswerContract,interviewComparisonContract,renderInterviewAnswer,interviewTopicFilterContract} from './interview-answer.mjs';
import {queryIdentity} from './assistant_user_tasks.mjs';
import {createInterviewKnowledgeStore} from './job_assistant_interviews.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {composeConsultationAnswer} from './consultation-answer.mjs';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
const req=(mode='topic',roles=[],topic='网络协议',quantity={kind:'default',count:null})=>({mode,roles,topic,quantity});
const src=(id,role,questions)=>({citation:'I'+id.repeat(24),queried_roles:[role],title:role+'面经',content_status:'detail',evidence_type:'reported_interview',candidate_questions:questions});
const evidence=(r,sources,id='q1')=>({id,role:r.roles.join('、')||r.topic,question:'准备原题',metric:'interviews',interview_request:r,interview:{sources},statistics:{count:sources.length}});
const answer=ids=>({intro:'先练习这些有原帖依据的问题。',insufficient_reason:'当前材料只有这些相关原题。',questions:ids.map(question_id=>({question_id,related_question_ids:[],priority:'core',reason:'有助于解释技术取舍。'}))});
test('exclusive contracts reject incompatible role/topic/quantity shapes; defaults stay independent',()=>{
 for(const r of [req('role_overview',['甲'],null),req('role_topic',['甲']),req(),req('compare',['甲','乙'],null)])assert.deepEqual(validateInterviewRequest(r),r);
 for(const r of [req('topic',['甲']),req('role_topic',[]),req('role_overview',['甲']),req('compare',['甲']),req('topic',[],null),req('topic',[],'主题',{kind:'count',count:0})])assert.throws(()=>validateInterviewRequest(r));
 assert.equal(interviewDisplayLimit(req('role_overview',['甲'],null)),10);assert.equal(interviewDisplayLimit(req()),8);
 assert.equal(interviewDisplayLimit(req('topic',[],'主题',{kind:'count',count:17})),17);
});
test('new semantic plans require a mode, preserve unknown role and do not use query wording to route',()=>{
 const plan={version:2,role:'其他职业',followup:false,queries:[{id:'q1',role:'其他职业',question:'任意原话不改变执行合同',metric:'interviews',group:'none',filters:{},interview:req('role_overview',['其他职业'],null)}],background:[]};
 const result=validateRecognizedIntent({type:'consultation',relation:'new',plan},{message:'任意输入'});assert.equal(result.plan.queries[0].interview.mode,'role_overview');
 delete plan.queries[0].group;delete plan.queries[0].filters;
 const defaults=validateRecognizedIntent({type:'consultation',relation:'new',plan},{message:'任意输入'});assert.equal(defaults.plan.queries[0].group,'none');assert.deepEqual(defaults.plan.queries[0].filters,{});
 delete plan.queries[0].interview;assert.throws(()=>validateRecognizedIntent({type:'consultation',relation:'new',plan},{message:'任意输入'}));
});
test('scope identity distinguishes modes, topics and requested counts, and matches saved evidence',()=>{
 const q={role:'测试',metric:'interviews',interview:req()},e={...q,interview_request:q.interview,interview:{sources:[]}};
 assert.equal(queryIdentity(q),queryIdentity(e));
 for(const r of [req('role_topic',['测试']),req('topic',[],'其他主题'),req('topic',[],'网络协议',{kind:'count',count:7})])assert.notEqual(queryIdentity(q),queryIdentity({...q,interview:r}));
});
test('topic answer selects a distinct prompt; shortages and bounded all remain explicit',()=>{
 const r=req(),ev=[evidence(r,[src('1','甲',['如何进行流量控制？'])])],c=interviewAnswerContract(ev,'原话');
 assert.equal(c.context.target_count,8);assert.match(c.style,/跨岗位技术专项/);assert(!c.style.includes('本链路只负责一个岗位的全景'));
 const draft=answer(['Q1']);delete draft.insufficient_reason;assert.throws(()=>c.render(draft),/不足/);
 const count=req('topic',[],'网络协议',{kind:'count',count:3});assert(renderInterviewAnswer(answer(['Q1']),ev,undefined,count)[0].incomplete);
 const all=req('topic',[],'网络协议',{kind:'all',count:null});const block=renderInterviewAnswer(answer(['Q1']),ev,undefined,all)[0];assert(block.incomplete);assert.match(block.text,/全库完整题单.*尚未完成/);
});
test('comparison requires both sides for a common topic and cannot call distinct originals identical',()=>{
 const r=req('compare',['甲','乙'],null),ev=[evidence(r,[src('1','甲',['如何设计缓存更新？']),src('2','乙',['如何处理缓存失效？'])])],c=interviewComparisonContract(ev,'比较',r);
 const value={summary:'这些样本有缓存方面的交集。',common:[{theme:'缓存',relation:'shared_topic',question_ids:['Q1','Q2'],explanation:'两边场景有差异。'}],differences:[{role:'甲',question_ids:['Q1'],explanation:'更新策略。'},{role:'乙',question_ids:['Q2'],explanation:'失效处理。'}]};
 assert.equal(c.render(value)[0].incomplete,false);
 assert.throws(()=>c.render({...value,common:[{...value.common[0],relation:'same_question'}]}),/原题不同/);
 assert.throws(()=>c.render({...value,common:[{...value.common[0],question_ids:['Q1']}]}),/不同岗位/);
 const missing=interviewComparisonContract([evidence(r,[src('1','甲',['如何设计缓存更新？'])])],'比较',r);
 assert(missing.render({...value,common:[],differences:[value.differences[0]]})[0].incomplete);
});
test('bounded comparison context does not starve the second role',()=>{
 const r=req('compare',['甲','乙'],null),ev=[evidence(r,[src('1','甲',Array.from({length:900},(_,i)=>`如何设计第${i}个缓存？`)),src('2','乙',['如何处理缓存失效？'])])];
 const c=interviewComparisonContract(ev,'比较',r);assert.equal(c.context.questions.length,800);assert(c.context.questions.some(q=>q.role==='乙'));
});
test('topic eligibility is independent of requested count, accepts zero and requires real quoted evidence',()=>{
 const r=req(),ev=[evidence(r,[src('1','甲',['如何实现流量控制？'])])],c=interviewTopicFilterContract(ev,r);
 assert.equal(c.context.request.quantity,undefined);assert.deepEqual(c.render({eligible:[]}),[]);
 assert.throws(()=>c.render({eligible:[{question_id:'Q1',basis:'相关',quote:'原文中没有的技术'}]}),/原文/);
 const selected=c.render({eligible:[{question_id:'Q1',basis:'考查网络流量控制机制',quote:'流量控制'}]});assert.equal(selected[0].id,'Q1');
});
test('topic retrieval crosses roles, role-topic keeps its scope, unknown role stays empty',async()=>{
 const root='E:/Codex/temp/20261209-interview-chains';await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(root+'/case-'),out=path.join(dir,'posts');await fs.mkdir(path.join(out,'面经数据'),{recursive:true});
 await fs.writeFile(path.join(dir,'tasks.json'),JSON.stringify([{id:'t',outputDir:out,interviews:{roleKey:'智能体/大模型应用'}}]));
 const base={platform:'nowcoder',role_key:'智能体/大模型应用',content_status:'detail',metrics:{}};
 const posts=[{...base,id:'1',url:'https://www.nowcoder.com/discuss/123',title:'智能体开发一面面经',content:'1. HTTP如何保持连接？\n2. 如何设计工具调用？'},{...base,id:'2',url:'https://www.nowcoder.com/discuss/124',title:'爬虫工程师一面面经',content:'1. HTTP如何缓存响应？\n2. 如何控制采集速率？'}];
 await fs.writeFile(path.join(out,'面经数据','nowcoder.checkpoint.json'),JSON.stringify({task_id:'t',role_key:base.role_key,posts}));
 const store=createInterviewKnowledgeStore(dir,{retrieve:async({posts,query})=>({posts:posts.map(p=>({post_key:p.key,rrf:1,matches:[]})),diagnostics:{mode:'fixture',warnings:[]}})});
 const all=await store.search({query:'HTTP',interviewRequest:req('topic',[],'HTTP'),strictRole:true});assert.equal(all.sources.length,2);assert(all.sources.every(s=>s.role_relevance==='topic_match'));
 const one=await store.search({query:'HTTP',interviewRequest:req('role_topic',['爬虫/数据采集'],'HTTP'),strictRole:true});assert.equal(one.sources.length,1);assert.match(one.sources[0].title,/爬虫/);
 const unknown=await store.search({query:'未知方向',interviewRequest:req('role_overview',['软件实施工程师'],null),strictRole:true});assert.equal(unknown.sources.length,0);
});
test('independent composition failure preserves successful query and background work',async()=>{
 const ev=[evidence(req(),[src('1','甲',['如何实现流量控制？'])]),evidence(req('topic',[],'另一主题'),[src('2','乙',['如何控制并发？'])],'q2')];
 let calls=0;const blocks=await composeConsultationAnswer({message:'两个独立需求',plan:{queries:ev,background:['解释学习方法']},evidence:ev,requests:[],env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'},fetcher:async(_url,options)=>{
  calls++;const body=JSON.parse(options.body),context=JSON.parse(body.messages[1].content);if(context.request?.topic==='另一主题')throw Error('fixture failure');
  const value=body.messages[0].content.includes('"eligible"')?{eligible:[{question_id:'Q1',basis:'考查网络协议流量控制',quote:'流量控制'}]}:context.request?answer(['Q1']):{blocks:[{type:'text',text:'可以分阶段练习。',refs:[]}]};
  return Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
 }});
 assert.equal(calls,4);assert(blocks.some(b=>b.refs.includes('q1')&&!b.incomplete));assert(blocks.some(b=>b.refs.includes('q2')&&b.incomplete));assert(blocks.some(b=>b.text.includes('分阶段')));
});
test('empty semantic topic eligibility never falls back to a tangential question',async()=>{
 const r=req(),ev=[evidence(r,[src('1','甲',['如何进行自我介绍？'])])];let calls=0;
 const blocks=await composeConsultationAnswer({message:'主题原题',plan:{queries:ev,background:[]},evidence:ev,requests:[],env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'},fetcher:async()=>{calls++;return Response.json({choices:[{message:{content:JSON.stringify({eligible:[]})}}]});}});
 assert.equal(calls,1);assert(blocks[0].incomplete);assert.equal(blocks[0].incomplete_reason,'evidence_insufficient');assert(!blocks[0].text.includes('自我介绍'));
});
test('graph keeps successful overview complete when an independent topic has no eligible originals',async()=>{
 const root='E:/Codex/temp/20261209-interview-chains';await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(root+'/graph-');
 const queries=[{id:'q1',role:'甲',question:'整体准备',metric:'interviews',group:'none',filters:{},interview:req('role_overview',['甲'],null)},{id:'q2',role:'网络协议',question:'专项准备',metric:'interviews',group:'none',filters:{},interview:req()}];
 const calls=[],agent=createTaskQueryAgent({repository:createAssistantSessionStore(dir,{protect:async(_op,v)=>v}),store:{},workspace:{},collection:{},interviewStore:{search:async args=>{calls.push(args.interviewRequest);return {sources:[src('1','甲',['如何做好自我介绍？'])]};}},getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'}),fetcher:async(_url,options)=>{
  const b=JSON.parse(options.body);return Response.json({choices:[{message:{content:JSON.stringify(b.messages[0].content.includes('"eligible"')?{eligible:[]}:answer(['Q1']))}}]});
 }});
 const turn=await agent.run({message:'两个独立需求'},{route:'career',plan:{version:2,role:'多目标',followup:false,queries,background:[]}});
 assert.deepEqual(calls.map(r=>r.mode),['role_overview','topic']);assert.deepEqual(calls[1].roles,[]);
 assert.deepEqual(turn.result.coverage.map(c=>c.status),['answered','partial']);assert.equal(turn.result.coverage[1].reason,'evidence_insufficient');assert.equal(turn.result.status,'partial');
});
