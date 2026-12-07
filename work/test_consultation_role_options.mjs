import test from 'node:test';
import assert from 'node:assert/strict';
import {consultationRoleOptions,consultationRoleId,bindConsultationRoles} from './consultation-role-options.mjs';
import {validateRecognizedIntent,recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {validateQueryPlan} from './insight-query-plan.mjs';
const agent='智能体/大模型应用',crawler='爬虫/数据采集';
const catalog={roles:[{role:agent,status:'ready'},{role:crawler,status:'ready'},{role:'数据标注',status:'queued'}]};
const options=consultationRoleOptions(catalog);
const query=(role,role_id,metric='salary',group='none',filters={})=>({id:'q1',role,role_id,metric,group,filters,question:role+'薪资'});
const plan=queries=>({version:2,role:'多岗位',followup:false,queries,background:[]});
test('ready-only stable role options canonicalize model phrasing without name whitelist',()=>{
 assert.equal(options.length,2);assert.equal(consultationRoleOptions({roles:[{role:agent,status:'ready',version:'new'}]})[0].role_id,options[0].role_id);
 const p=plan([query('智能体相关岗位',options[0].role_id)]);
 const value=validateRecognizedIntent({type:'consultation',relation:'new',plan:p},{message:'智能体赚多少',roleOptions:options});
 assert.equal(value.plan.queries[0].role,'智能体相关岗位');assert.equal(value.plan.queries[0].role_id,undefined);
 assert.deepEqual(validateQueryPlan(value.plan),value.plan);
 assert.equal(value.diagnostic.role_selection,'deferred_to_select_roles');
});
test('reject invented, missing, retired or conflicting IDs; unmatched narrow roles stay separate',()=>{
 assert.throws(()=>bindConsultationRoles(plan([query(agent,'role_00000000000000000000')]),options),/invalid/);
 const missing=query(agent,undefined);delete missing.role_id;
 assert.throws(()=>bindConsultationRoles(plan([missing]),options),/required/);
 assert.throws(()=>bindConsultationRoles(plan([query(agent,options[0].role_id)]),options.slice(1)),/invalid/);
 assert.throws(()=>bindConsultationRoles(plan([query(crawler,options[0].role_id)]),options),/conflict/);
 const p=bindConsultationRoles(plan([query('浏览器自动化智能体',null)]),options);
 assert.equal(validateQueryPlan(p).queries[0].role,'浏览器自动化智能体');assert.equal(validateQueryPlan(p).queries[0].role_id,null);
 assert.equal(validateQueryPlan(plan([query('智能体岗位、爬虫岗位',null)])).queries[0].role,'智能体岗位、爬虫岗位'); // Selector must treat multiple occupations as uncertain.
});
test('E07 query contract can keep both full salary cohorts and all experience distributions',()=>{
 const queries=[agent,crawler].flatMap(role=>[query(role,consultationRoleId(role)),{...query(role,consultationRoleId(role),'distribution','experience'),question:role+'经验构成'}]).map((q,i)=>({...q,id:'q'+(i+1)}));
 const p=validateQueryPlan(bindConsultationRoles(plan(queries),options));
 assert.equal(p.queries.length,4);assert.ok(p.queries.every(q=>!Object.hasOwn(q.filters,'experience')));
 assert.equal(p.queries.filter(q=>q.metric==='distribution'&&q.group==='experience').length,2);
});
test('model request receives current choices and raw plan is retained for audit',async()=>{
 let payload;
 const result=await recognizeAssistantIntent({message:'智能体相关岗位薪资',catalog,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'test'},fetcher:async(_u,args)=>{
  payload=JSON.parse(args.body);return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({type:'consultation',relation:'new',plan:plan([query('智能体相关岗位',options[0].role_id)])})}}],usage:{prompt_tokens:1,completion_tokens:1}});
 }});
 assert.deepEqual(JSON.parse(payload.messages[1].content).available_roles,options);
 assert.match(payload.messages[0].content,/role_id=null/);
 assert(!payload.messages[0].content.includes('两岗位共18项查询'));
 assert.equal(result.plan.queries[0].role,'智能体相关岗位');assert.equal(result.diagnostic.model_plan.queries[0].role,'智能体相关岗位');
});
