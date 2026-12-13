import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
import {createInterviewKnowledgeStore} from './job_assistant_interviews.mjs';
import {handleRetiredInterviewClassifier} from './interview-classifier-retired.mjs';

test('retired interview endpoints reject stale start, publish and activation requests',async()=>{
 for(const path of ['/api/interviews/classifier','/api/interviews/classifier/start','/api/interviews/classifier/publish-labels','/api/interviews/classifier/activate']){
  let status,body;const response={writeHead:code=>{status=code;},end:value=>{body=JSON.parse(value);}};
  assert.equal(await handleRetiredInterviewClassifier({method:'POST'},response,path),true);
  assert.equal(status,410);assert.equal(body.code,'INTERVIEW_CLASSIFIER_RETIRED');assert.equal(body.enabled,false);
 }
 assert.equal(await handleRetiredInterviewClassifier({},null,'/api/insights/classifier/start'),false);
});
test('strict interview scope excludes body-only related developer material from sources and denominators',async()=>{
 const root='E:/Codex/temp/20261122-interview-scope';await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(path.join(root,'case-')),outputDir=path.join(dir,'posts');await fs.mkdir(path.join(outputDir,'面经数据'),{recursive:true});
 await fs.writeFile(path.join(dir,'tasks.json'),JSON.stringify([{id:'t',outputDir,interviews:{roleKey:'智能体/大模型应用'}}]));
 const base={platform:'nowcoder',role_key:'智能体/大模型应用',content_status:'detail',metrics:{},created_at:'2026-11-21'};
 const posts=[{...base,id:'1',url:'https://www.nowcoder.com/discuss/123',title:'智能体开发工程师一面面经',content:'1. RAG如何设计检索？\n2. LangGraph如何进行工具调用？\n3. 简述消息队列的工作流程\n'+ '我的项目是智能体应用研发。'.repeat(15)},{...base,id:'2',url:'https://www.nowcoder.com/discuss/124',title:'后端开发一面面经',content:'1. 项目中如何使用智能体与LangGraph？\n2. Redis为什么快？\n'+'后端项目中接入了智能体和RAG大模型问答。'.repeat(10)}];
 await fs.writeFile(path.join(outputDir,'面经数据','nowcoder.checkpoint.json'),JSON.stringify({task_id:'t',role_key:'智能体/大模型应用',posts}));
 posts[0].qwen_annotation={label:'exclude',material_type:'promotion',questions:[]};posts[0].supervised_relevance={rawDecision:'exclude',decision:'exclude'};
 await fs.writeFile(path.join(outputDir,'面经数据','nowcoder.checkpoint.json'),JSON.stringify({task_id:'t',role_key:'智能体/大模型应用',posts}));
 const store=createInterviewKnowledgeStore(dir,{enrich:async()=>{throw Error('retired model must not run');}}),broad=await store.search({filters:{roles:['智能体/大模型应用']}}),strict=await store.search({filters:{roles:['智能体/大模型应用']},strictRole:true});
 assert.equal(broad.sources.length,2);assert.equal(strict.sources.length,1);assert.equal(strict.sources[0].role_relevance,'title_match');assert.equal(strict.interview_statistics.eligible_posts,1);assert.equal(strict.interview_statistics.excluded_weak_posts,1);assert(strict.sources[0].candidate_questions.some(q=>q.includes('简述消息队列的工作流程')));
});
