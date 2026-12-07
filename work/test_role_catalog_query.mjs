import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {catalogPlan,validateCatalogQuery,queryRoleCatalog,catalogAnswer,catalogResponse,validateCatalogResponse} from './role-catalog-query.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {createInsightQueryAgent} from './insight-query-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createCareerWorkspace} from './career_workspace.mjs';
const e18={resource:'classifiers',status:'trained_success',include_job_count:false},e19={resource:'datasets',status:'queryable',include_job_count:true};
const catalog=async()=>({roles:[{role:'爬虫',status:'ready',source:'trained',version:'v1'},{role:'爬虫',status:'ready',source:'trained',version:'v2'},{role:'智能体',status:'ready',source:'bundled',version:'v1'},{role:'后端',status:'training'},{role:'旧岗位',status:'rejected'}]});
test('catalog requires compatible parameters but no role or task ID, rejects hidden write/filter arguments',()=>{
 assert.deepEqual(validateQueryPlan(catalogPlan(e18)),catalogPlan(e18));
 assert.throws(()=>validateCatalogQuery({...e18,status:'queryable'}),/invalid_catalog_query/);
 for(const extra of [{role:'爬虫'},{refresh:true},{task_id:'x'},{include_job_count:'true'}])assert.throws(()=>validateCatalogQuery({...e18,...extra}),/invalid/);
 const intent=validateRecognizedIntent({type:'catalog',query:e19},{message:'现在有哪些岗位能查'});assert.equal(intent.route,'career');assert.equal(intent.plan.kind,'catalog');assert(!intent.plan.role);
});
test('successful classifiers deduplicate versions and always return linked snapshot inventory to AI',async()=>{
 let checks=0;const result=await queryRoleCatalog(e18,{catalog,readiness:async(p,options)=>{checks++;assert.equal(options.schedule,false);return {status:'ready',publication:{id:p.role,version:'v2'}};},countJobs:async()=>17});
 assert.equal(result.total,2);assert.equal(result.rows.find(r=>r.role==='爬虫').version,'v2');assert.equal(result.local_trained_count,1);assert.equal(result.bundled_count,1);assert.equal(checks,2);assert(result.inventory.every(r=>r.job_count===17&&r.snapshot_id));
 assert.match(catalogAnswer(result),/本机训练通过 1 个，预置合格 1 个/);
});
test('queryable datasets exclude unprepared/new classifier versions and never schedule preprocessing',async()=>{
 const result=await queryRoleCatalog(e19,{catalog,readiness:async(p,options)=>{assert.equal(options.schedule,false);return p.role==='爬虫'?{status:'preparing'}:{status:'ready',publication:{id:'g',version:'v1',created:'2026-11-26T00:00:00Z'}};},countJobs:async()=>12});
 assert.equal(result.total,1);assert.equal(result.rows[0].role,'智能体');assert.equal(result.rows[0].job_count,12);assert.equal(result.rows[0].snapshot_id,'g');assert.equal(result.unavailable[0].role,'爬虫');
});
test('count failure is null/unavailable, distinct from a genuinely empty published dataset',async()=>{
 const result=await queryRoleCatalog(e19,{catalog,readiness:async p=>({status:'ready',publication:{id:p.role}}),countJobs:async p=>{if(p.id==='爬虫')throw Error('database busy');return 0;}});
 assert.equal(result.total,2);assert.equal(result.complete,false);assert.equal(result.rows.find(r=>r.role==='爬虫').job_count,null);assert.equal(result.rows.find(r=>r.role==='智能体').job_count,0);assert.match(catalogAnswer(result),/暂不可得/);
 const plan=catalogPlan(e19),response=catalogResponse(plan,[result]);validateCatalogResponse(response,plan);response.blocks[0].text+='虚构数字';assert.throws(()=>validateCatalogResponse(response,plan),/mismatch/);
});
test('readiness failure reports incomplete catalog, never claims definitively zero queryable directions',async()=>{
 const result=await queryRoleCatalog(e19,{catalog,readiness:async()=>{throw Error('read failed');}});assert(!result.complete);assert.equal(result.unavailable.length,2);assert.match(catalogAnswer(result),/状态读取失败/);
});
test('actual graph routes E18/E19 through one query_catalog node, bypasses readiness/metrics, preserves preceding question context',async()=>{
 const root='E:/Codex/temp/20261126-catalog-query/'+randomUUID();await fs.mkdir(root,{recursive:true});const repository=createAssistantSessionStore(root,{protect:async(_operation,value)=>value});
 const prior={version:2,role:'爬虫',queries:[{id:'q1',role:'爬虫',metric:'salary',group:'none',filters:{city:['广州']},question:'工资'}],background:[],followup:false};
 const id=randomUUID();await repository.write({id,title:'目录测试',created:1,updated:1,state:{insightPlan:prior,history:[]},turns:[]});
 let calls=0;
 const store={queryCatalog:async q=>{calls++;return queryRoleCatalog(q,{catalog,readiness:async()=>({status:'ready',publication:{id:'g',created:'2026-11-26',version:'v1'}}),countJobs:async()=>17});},readiness:()=>{throw Error('wrong graph branch');},query:()=>{throw Error('wrong metric branch');}};
 const agent=createInsightQueryAgent({repository,store,workspace:{},collection:{}});
 for(const query of [e18,e19]){const turn=await agent.run({conversationId:id,message:query===e18?'训练好了几个分类器？':'那现在能查哪些岗位？每个方向多少条？'},{route:'career',plan:catalogPlan(query)});
   assert.equal(turn.result.status,'ready');assert.deepEqual(turn.result.node_trace.map(t=>t.node),['validate_plan','query_catalog','compose_answer','validate_evidence']);assert.equal(turn.trace[0].tool,'query_role_catalog');assert.equal(turn.usage.requests,0);
 }
 assert.equal(calls,2);assert.deepEqual((await repository.read(id)).state.insightPlan,prior);
 const workspace=createCareerWorkspace({repository});assert.equal(await workspace.run({conversationId:id,message:'查看分类器'},{route:'career',plan:catalogPlan(e18)}),null);
});
