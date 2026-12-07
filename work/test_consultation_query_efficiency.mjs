import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {summarizeQuery} from './insight-query-store.mjs';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {consultationRoleId} from './consultation-role-options.mjs';
import {validateQueryPlan} from './insight-query-plan.mjs';
const publication={id:'g',role:'测试方向',version:'v',rules_hash:'r',revision:'1',created:'today'};
test('background concepts mentioning duties do not synthesize database queries',()=>{
 const p=validateQueryPlan({version:2,role:'职业概念',followup:false,queries:[],background:['从职责与工作内容解释职业概念关系，不查询岗位统计']});
 assert.deepEqual(p.queries,[]);assert.deepEqual(validateQueryPlan(p),p);
});
test('keyword ranking counts full cohort and retains three literal sources without a term-by-row citation scan',()=>{
 let reads=0;
 const rows=Array.from({length:120},(_,i)=>({key:'j'+i,semantic_labeled:true,tasks:['负责数据清洗','负责数据清洗',...Array.from({length:60},(_,n)=>'独有-'+i+'-'+n)],get semantic_evidence(){reads++;return {title:'标题'+i,tasks:[{name:'负责数据清洗',quote:'负责数据清洗，批次'+i}]};}}));
 const e=summarizeQuery(rows,{id:'q1',metric:'tasks',group:'none',filters:{}},publication);
 assert.equal(e.statistics.count,120);assert.equal(e.statistics.tagged_count,120);assert.equal(e.items.length,1);assert.equal(e.items[0].name,'数据清洗');assert.equal(e.items[0].count,120);
 assert.deepEqual(e.items[0].evidence.map(x=>[x.job_key,x.quote]),[['j0','负责数据清洗，批次0'],['j1','负责数据清洗，批次1'],['j2','负责数据清洗，批次2']]);
 assert(reads<=300,'must not construct citations for discarded terms');
});
const query=(id,role,metric='tasks',filters={})=>({id,role,question:role+'的问题',metric,group:'none',filters});
async function fixture(){const root='E:/Codex/temp/20261205-query-efficiency';await fs.mkdir(root,{recursive:true});return createAssistantSessionStore(await fs.mkdtemp(root+'/case-'),{protect:async(_op,text)=>text});}
function agent(repository,queryFn){return createTaskQueryAgent({repository,workspace:{},collection:{},store:{roleOptions:async()=>[],readiness:async()=>({status:'ready',publication}),query:queryFn},selectRoles:async({plan})=>[...new Set(plan.queries.map(q=>q.role))].map(target=>({target,status:'matched',role:publication.role,role_id:consultationRoleId(publication.role)}))});}
const evidence=q=>({...q,statistics:{count:5},items:[{name:'实际标签',count:5}],provenance:{generation:publication.id,classifier:publication.version,rules:publication.rules_hash,revision:publication.revision}});
test('aliases share same snapshot execution but preserve original questions and distinct scopes',async()=>{
 const calls=[],a=agent(await fixture(),async p=>{calls.push(p.queries[0]);return [evidence(p.queries[0])];});
 const queries=[query('q1','称呼甲'),query('q2','称呼乙'),query('q3','称呼乙','skills'),query('q4','称呼乙','tasks',{city:['上海']}),{...query('q5','称呼乙'),exclude_filters:{city:['上海']}}];
 const t=await a.run({message:'查询各自范围'},{route:'career',plan:{version:2,role:'多个称呼',followup:false,queries,background:[]}});
 assert.equal(calls.length,4);assert.equal(t.result.evidence.length,5);
 assert.deepEqual(t.result.evidence.slice(0,2).map(e=>[e.id,e.requested_role,e.question]),[['q1','称呼甲','称呼甲的问题'],['q2','称呼乙','称呼乙的问题']]);
 assert.equal(t.trace.filter(t=>t.tool==='reuse_snapshot_query').length,1);
});
test('failed or wrong-scope results are not reused for another target',async()=>{
 let calls=0;const a=agent(await fixture(),async p=>{calls++;return [{...evidence(p.queries[0]),...(calls===1?{role:'错误方向'}:{})}];});
 const t=await a.run({message:'比较称呼'},{route:'career',plan:{version:2,role:'多个称呼',followup:false,queries:[query('q1','称呼甲'),query('q2','称呼乙')],background:[]}});
 assert.equal(calls,2);assert.deepEqual(t.result.evidence.map(e=>e.id),['q2']);
});
