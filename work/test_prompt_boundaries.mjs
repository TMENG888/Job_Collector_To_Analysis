import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {intentPrompt,recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {roleOptionsContract} from './consultation-role-options.mjs';
import {profilePatchPrompt,profileReviewPrompt} from './profile_edit_contract.mjs';
import {profilePolicyPrompt} from './profile_matching_policy.mjs';
import {profileDiagnosisPrompt,profileDiagnosisReviewPrompt} from './profile_matching_diagnosis.mjs';
import {qualificationReviewPrompt,requirementPrompt,requirementJudgmentPrompt} from './resume_requirement_coverage.mjs';
import {careerVerificationPrompt} from './mixed-career-agent.mjs';
import {createToolCapabilitySession,nodeCapabilities} from './assistant_node_capabilities.mjs';

const prompts=[intentPrompt,roleOptionsContract,profilePatchPrompt,profileReviewPrompt,profilePolicyPrompt,profileDiagnosisPrompt,profileDiagnosisReviewPrompt,qualificationReviewPrompt,requirementPrompt,requirementJudgmentPrompt,careerVerificationPrompt];
const registry=[...new Set(Object.values(nodeCapabilities).flatMap(n=>n.tools))].map(name=>({type:'function',function:{name,parameters:{properties:{}}}}));
registry.push({type:'function',function:{name:'career_workspace',parameters:{properties:{operation:{enum:[...new Set(Object.values(nodeCapabilities).flatMap(n=>n.operations||[]))]}}}}});
for(const initial of Object.keys(nodeCapabilities))prompts.push(createToolCapabilitySession(registry,{initial}).prompt());
test('production prompt assemblies exclude known evaluation prescriptions',()=>{
 const forbidden=['现在可以看了吗','广州爬虫和深圳智能体','明确要求三年以上经验的先别给我','只需要深圳的','先检查我有没有FastAPI','LangGraph仅教程实践','纠正LangGraph无线上项目','例如fatsapi','两岗位共18项查询','2023.09–2027.06','当前2026年12月','浏览器自动化智能体','刚才查岗位和补充简历分别花了多少钱','让模型自动使用网页的软件岗位'];
 for(const text of forbidden)for(const [i,p] of prompts.entries())assert(!p.includes(text),`prompt ${i} contains ${text}`);
});
test('catalog schema failures repair once without substituting a broader role',async()=>{
 const message='查询自动巡检电站设备的机器人开发工作数量';
 const query={id:'q1',role:'自动巡检电站设备的机器人开发',question:message,metric:'count',group:'none',filters:{}};
 let calls=0;
 const r=await recognizeAssistantIntent({message,catalog:{roles:[{role:'软件开发',status:'ready'}]},env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'},fetcher:async(_url,args)=>{
  calls++;const p=JSON.parse(args.body);if(calls===2)assert.equal(JSON.parse(p.messages[1].content).plan_validation_feedback.error,'invalid_query_plan');
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({type:'consultation',relation:'new',plan:{version:2,role:query.role,followup:false,queries:[query],background:calls===1?[{question:'解释范围'}]:['解释范围']}})}}],usage:{prompt_tokens:2,completion_tokens:1}});
 }});
 assert.equal(calls,2);assert.equal(r.plan.queries[0].role,query.role);assert.equal(r.plan.queries[0].role_id,undefined);assert.equal(r.diagnostic.additional_requests.length,1);
 let failures=0;
 const failed=await recognizeAssistantIntent({message,catalog:{roles:[]},env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'},fetcher:async()=>{failures++;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({type:'consultation',relation:'new',plan:{version:2,role:query.role,followup:false,queries:[query],background:[{question:'解释范围'}]}})}}],usage:{prompt_tokens:1,completion_tokens:1}});}});
 assert.equal(failures,2);assert.equal(failed.route,'clarify');
});
test('no production import of tests or removed phrase routing shortcuts',async()=>{
 for(const file of ['job_assistant_chat.mjs','job_assistant_intent_api.mjs','insight-task-agent.mjs']){
  const s=await fs.readFile(new URL(file,import.meta.url),'utf8');
  assert(!/isConsultationStatusFollowup|clearlyRequestsPersonalJobs|from\s+['"][^'"]*test_/.test(s));
 }
});
test('original evaluation input is user data, not a fixed route override',async()=>{
 const message='按我的经历，在广州做爬虫和去深圳做智能体哪个更现实？帮我各找几个。';let calls=0;
 const r=await recognizeAssistantIntent({message,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'},fetcher:async(_url,args)=>{
  calls++;const p=JSON.parse(args.body);assert(!p.messages[0].content.includes(message));assert.equal(JSON.parse(p.messages[1].content).message,message);
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({type:'clarify',question:'请提供用于匹配的个人画像。'})}}],usage:{prompt_tokens:1,completion_tokens:1}});
 }});
 assert.equal(calls,1);assert.equal(r.route,'clarify');assert.equal(r.question,'请提供用于匹配的个人画像。');
});
