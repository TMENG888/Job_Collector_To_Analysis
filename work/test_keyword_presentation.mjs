import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {renderConsultationAnswer,composeConsultationAnswer} from './consultation-answer.mjs';
import {evidenceBlocks,validateInsightResponse} from './insight-query-agent.mjs';
import {beginUserTask,rememberTaskEvidence,reusableTaskEvidence,queryIdentity} from './assistant_user_tasks.mjs';
import {FIELD_KEYWORD_VERSION} from '../job_collector_ui/public/insight-field-keywords.js';
import {KEYWORD_SEARCH_VERSION} from './insight-keyword-search.mjs';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {consultationRoleId} from './consultation-role-options.mjs';
const q=(id='q1',view='text',metric='skills')=>({id,role:'测试方向',question:'本项咨询',metric,group:'none',filters:{},...(view?{keyword_view:view}:{})});
const plan=queries=>({version:2,role:'测试方向',followup:false,queries,background:[]});
const publication={id:'g',role:'测试方向',version:'v',rules_hash:'r',revision:'1',created:'2026-12-08'};
const evidence=query=>({...query,statistics:{count:5,tagged_count:5},items:[{name:'SQL',count:3}],provenance:{generation:'g',classifier:'v',rules:'r',revision:'1',prepared_at:'2026-12-08',keyword_version:FIELD_KEYWORD_VERSION,keyword_search_version:KEYWORD_SEARCH_VERSION}});
const prose={type:'text',text:'根据岗位证据说明能力侧重。',refs:['q1']};
test('presentation is a mutually exclusive keyword-only contract; omission is text and never inherits old clouds',()=>{
 const previous=validateQueryPlan(plan([q('q1','wordcloud')]));
 const current=validateQueryPlan({...plan([q('q1',null)]),followup:true},{previous});assert.equal(current.queries[0].keyword_view,'text');assert.deepEqual(validateQueryPlan(current),current);
 for(const query of [q('q1','both'),q('q1','wordcloud','salary'),q('q1',['wordcloud','text'])])assert.throws(()=>validateQueryPlan(plan([query])),/keyword_view/);
});
test('mixed needs render only overview clouds and suppress an unauthorized model chart',()=>{
 const rows=[evidence(q()),evidence(q('q2','wordcloud','tasks')),evidence({...q('q3','text'),role:'另一方向'})];
 const result=renderConsultationAnswer({blocks:[prose,{type:'chart',ref:'q1'},{type:'chart',ref:'q2'}]},{plan:plan(rows),evidence:rows});assert.deepEqual(result.filter(b=>b.type==='selected_chart').map(b=>b.ref),['q2']);
 const fallback=evidenceBlocks(rows);assert.deepEqual(fallback.filter(b=>b.type==='chart').map(b=>b.ref),['q2']);validateInsightResponse({blocks:fallback,evidence:rows});
 assert.throws(()=>validateInsightResponse({blocks:[{type:'chart',view:'wordcloud',ref:'q1',items:rows[0].items}],evidence:rows}),/未选择词云/);
});
test('current plan overrides old evidence presentation and missing authorization does not create a chart',()=>{
 const old=evidence(q('q1','wordcloud'));const blocks=renderConsultationAnswer({blocks:[prose]},{plan:plan([q()]),evidence:[old]});assert.equal(blocks.length,1);assert.equal(old.keyword_view,'wordcloud');
 const unmarked=evidence(q('q1',null));assert(!evidenceBlocks([unmarked]).some(b=>b.type==='chart'));
 const empty={...old,items:[]};assert.equal(renderConsultationAnswer({blocks:[prose]},{plan:plan([q('q1','wordcloud')]),evidence:[empty]}).length,1);
});
test('same data may be reused across views but each answer adopts its current view',()=>{
 const state={},old=evidence(q('q1','wordcloud')),run=beginUserTask(state,{message:'概况',queries:[old]});rememberTaskEvidence(state,run,[old],'old-turn');
 assert.equal(queryIdentity(old),queryIdentity(q()));assert.equal(reusableTaskEvidence(state,q(),publication).keyword_view,'text');assert.equal(reusableTaskEvidence(state,q('q1',null),publication).keyword_view,'text');assert.equal(old.keyword_view,'wordcloud');
});
test('composition exposes only authorized charts and keeps text-only evidence available',async()=>{
 let context,system;const rows=[evidence(q()),evidence(q('q2','wordcloud','tasks'))];
 const result=await composeConsultationAnswer({message:'独立的两项需求',plan:plan(rows),evidence:rows,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'},requests:[],fetcher:async(_url,options)=>{const body=JSON.parse(options.body);system=body.messages[0].content;context=JSON.parse(body.messages[1].content);return Response.json({choices:[{message:{content:JSON.stringify({blocks:[prose,{type:'chart',ref:'q1'}]})},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1}});}});
 assert.deepEqual(context.available_charts,[{ref:'q2',metric:'tasks'}]);assert.equal(context.query_results.length,2);assert.equal(context.query_results[0].keyword_view,'text');assert.match(system,/不能证明技能组合共现/);assert.deepEqual(result.filter(b=>b.type==='selected_chart').map(b=>b.ref),['q2']);
});
test('graph fallback and same-turn query dedup retain independent presentation per need',async()=>{
 const root='E:/Codex/work/2026-12-08-keyword-presentation';await fs.mkdir(root,{recursive:true});const repository=createAssistantSessionStore(await fs.mkdtemp(root+'/case-'),{protect:async(_operation,text)=>text});let calls=0;
 const agent=createTaskQueryAgent({reviewGoals:async({plan})=>plan,repository,workspace:{},collection:{},store:{roleOptions:async()=>[],readiness:async()=>({status:'ready',publication}),query:async p=>{calls++;return [evidence(p.queries[0])];}},selectRoles:async()=>[{target:'测试方向',status:'matched',role:'测试方向',role_id:consultationRoleId('测试方向')}],getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'}),fetcher:async()=>Response.json({choices:[{message:{content:'broken response'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1}})});
 const result=await agent.run({message:'综合概况与单项核实'},{route:'career',plan:plan([q('q1','wordcloud'),q('q2','text')])});assert.equal(calls,1);assert.deepEqual(result.result.evidence.map(e=>e.keyword_view),['wordcloud','text']);assert.deepEqual(result.blocks.filter(b=>b.type==='chart').map(b=>b.ref),['q1']);
});
test('multiple directions alone cannot trigger clouds; explicit overview still shows all directions',()=>{
 const rows=Array.from({length:5},(_,i)=>evidence({...q('q'+(i+1)),role:'方向'+i}));const output=()=>renderConsultationAnswer({blocks:[prose]},{plan:plan(rows),evidence:rows});assert.equal(output().length,1);for(const row of rows)row.keyword_view='wordcloud';assert.equal(output().filter(b=>b.type==='selected_chart').length,5);
});
