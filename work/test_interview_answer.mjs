import test from 'node:test';
import assert from 'node:assert/strict';
import {interviewQuestionCatalog,renderInterviewAnswer,interviewQuestionFallback,cleanInterviewQuestion} from './interview-answer.mjs';
import {composeConsultationAnswer} from './consultation-answer.mjs';
import fs from 'node:fs/promises';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
const source=(id,questions)=>({citation:'I'+id.repeat(24),source_type:'interview',title:'工程师面试记录',url:'https://www.nowcoder.com/discuss/'+id,evidence_type:'reported_interview',content_status:'detail',candidate_questions:questions,question_excerpts:questions.slice(0,5)});
const evidence=[{id:'q1',role:'测试方向',metric:'interviews',statistics:{count:2},interview:{sources:[source('1',['1. 如何定位请求失败？','2. 请介绍自己？','3. 如何维护数据一致性？']),source('2',['1) 如何维护数据一致性？'])]}}];
const draft=()=>({intro:'先准备核心技术，再练习项目表达。',questions:[{question_id:'Q2',related_question_ids:[],priority:'general',reason:'准备简洁的背景介绍。'},{question_id:'Q3',related_question_ids:['Q4'],priority:'core',reason:'检验数据可靠性的基本判断。'},{question_id:'Q1',related_question_ids:[],priority:'practice',reason:'通过排查过程解释工程经验。'}]});
test('normalizes original numbering without losing technical numbers',()=>{
 assert.equal(cleanInterviewQuestion(' - 1)  2. HTTP/2 与 HTTP/1.1 有何区别？'),'HTTP/2 与 HTTP/1.1 有何区别？');
});
test('groups source-linked originals and sorts preparation tiers, not popularity',()=>{
 const [block]=renderInterviewAnswer(draft(),evidence);
 assert.equal(block.interview_question_groups.length,3);assert.match(block.text,/1\. \*\*如何维护数据一致性？/);
 assert(block.text.indexOf('[I'+'1'.repeat(24)+']')<block.text.indexOf('2. **'));
 assert(block.text.includes('[I'+'2'.repeat(24)+']'));assert.equal(block.interview_question_groups[0].questions.length,2);
 assert(!block.text.includes('1)'));assert.deepEqual(block.refs,['q1']);
});
test('rejects fabricated IDs, repeated IDs, missing reasons and invalid priorities',()=>{
 for(const edit of [d=>d.questions[0].question_id='Q99',d=>d.questions[0].related_question_ids=['Q3'],d=>d.questions[0].reason='',d=>d.questions[0].priority='__proto__']){const d=draft();edit(d);assert.throws(()=>renderInterviewAnswer(d,evidence));}
});
test('excludes incomplete/reference sources and does not merge different roles',()=>{
 const extra=structuredClone(evidence);extra[0].interview.sources.push({...source('3',['一个参考问题？']),evidence_type:'reference_article'});
 assert.equal(interviewQuestionCatalog(extra).length,4);
 const mixed=[...evidence,{...evidence[0],id:'q2',role:'另一个方向',interview:{sources:[source('4',['如何维护数据一致性？'])]}}];
 const d=draft();d.questions[1].related_question_ids=['Q4','Q5'];assert.throws(()=>renderInterviewAnswer(d,mixed),/不同岗位/);
});
test('fallback deduplicates exact questions and never claims importance was completed',()=>{
 const [block]=interviewQuestionFallback(evidence);assert.match(block.text,/未完成备考重要性排序/);assert.equal((block.text.match(/如何维护数据一致性/g)||[]).length,1);assert.equal(block.answer_composed,undefined);
});
test('interview contract bypasses salary numeric rules and validates bounded repair',async()=>{
 const ev=structuredClone(evidence);ev[0].interview.sources[0].candidate_questions[0]='1. HTTP/2 有何特点？';
 let calls=0;const requests=[];
 const blocks=await composeConsultationAnswer({message:'请按重要程度整理这些面试问题',plan:{queries:[{id:'q1',metric:'interviews'}],background:[]},evidence:ev,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'},requests,fetcher:async(_url,options)=>{
  const body=JSON.parse(options.body);assert.match(body.messages[0].content,/related_question_ids/);assert(!body.messages[0].content.includes('爬虫'));
  const value=draft();if(!calls++)value.questions[0].question_id='invented';
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:80}});
 }});
 assert.equal(calls,2);assert.equal(requests.length,2);assert.match(blocks[0].text,/HTTP\/2/);assert(blocks[0].answer_composed);
});
test('related but distinct originals retain their own citations and double-digit list nesting',()=>{
 const d=draft();d.questions[1].related_question_ids=['Q1'];d.questions=d.questions.slice(0,2);
 const block=renderInterviewAnswer(d,evidence)[0];assert(!block.text.includes('如何定位请求失败？'));assert.equal(block.interview_followups[0].after,1);assert.match(block.interview_followups[0].text,/如何定位请求失败？.*\[I/);
 const ev=structuredClone(evidence);ev[0].interview.sources=[source('1',Array.from({length:12},(_,i)=>`${i+1}. 技术问题${i+1}如何处理？`))];
 const v={intro:'按准备价值排序。',questions:Array.from({length:11},(_,i)=>({question_id:'Q'+(i+1),related_question_ids:i===9?['Q12']:[],priority:'core',reason:'用于梳理技术思路。'}))};
 const result=renderInterviewAnswer(v,ev)[0];assert.match(result.text,/10\. \*\*技术问题10如何处理？\*\*[^\n]*\n {4}用于/);assert.equal(result.interview_followups[0].after,10);assert.match(result.interview_followups[0].text,/技术问题12/);
});
test('real graph keeps composition failure pending and accepts ordered interview answer',async()=>{
 const root='E:/Codex/temp/20261209-interview-graph';await fs.mkdir(root,{recursive:true});
 const plan={version:2,role:'爬虫/数据采集',followup:false,queries:[{id:'q1',role:'爬虫/数据采集',question:'准备面试问题',metric:'interviews',group:'none',filters:{}}],background:[]};
 for(const failure of [true,false]){
  const repository=createAssistantSessionStore(await fs.mkdtemp(root+'/case-'),{protect:async(_op,value)=>value});
  const agent=createTaskQueryAgent({repository,store:{},workspace:{},collection:{},interviewStore:{search:async()=>evidence[0].interview},getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'}),fetcher:async()=>{if(failure)throw Error('fixture compose failure');return Response.json({choices:[{message:{content:JSON.stringify(draft())}}],usage:{prompt_tokens:10,completion_tokens:10}});}});
  const turn=await agent.run({message:'准备面试问题'},{route:'career',plan});
  assert.equal(turn.result.status,failure?'partial':'ready');assert.equal(turn.result.coverage[0].status,failure?'partial':'answered');
  assert.equal(turn.blocks.some(b=>b.answer_composed),!failure);assert(turn.answer.includes('[I'));
 }
});
