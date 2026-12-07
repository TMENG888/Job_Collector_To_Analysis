import {SALARY_SERIES_VERSION} from './insight-salary-series.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createInsightQueryAgent} from './fixture-consultation-selector.mjs';
import {validateInsightResponse} from './insight-query-agent.mjs';
import {validateQueryPlan,isInsightContinuation} from './insight-query-plan.mjs';
import {createCareerWorkspace} from './career_workspace.mjs';
const root='E:/Codex/temp/20261122-multi-task-tests';await fs.mkdir(root,{recursive:true});
const q=(id,role,metric='salary',filters={})=>({id,role,question:role+'的'+metric,metric,group:'none',filters});
const plan=queries=>({version:2,role:'多岗位',followup:false,queries,background:[]});
async function fixture(){const dir=await fs.mkdtemp(root+'/case-');return createAssistantSessionStore(dir,{protect:async(_op,text)=>text});}
const e=(q,n)=>({...q,...(q.metric==='salary'?{salary_experience:{version:SALARY_SERIES_VERSION,points:[]}}:{}),statistics:{count:n,salary_count:5,converted_count:0,p25:n-1,median:n,p75:n+1},items:[],provenance:{role:q.role,generation:q.role+'-g',classifier:'model-v1',rules:'rules-v1',revision:'1',prepared_at:'today'},notice:''});
test('v2 requires each task role and prevents misleading legacy role labels',()=>{
 assert.throws(()=>validateQueryPlan(plan([{...q('q1','爬虫'),role:undefined}])),/role_required/);
 const original={...q('q1','智能体开发'),question:'爬虫的薪资'};assert.equal(validateQueryPlan(plan([original])).queries[0].question,original.question); // Semantic conflict is checked by select_roles, not keyword regex.
 const p=validateQueryPlan(plan(Array.from({length:10},(_,i)=>q('q'+(i+1),i%2?'爬虫':'智能体开发'))));assert.equal(p.queries.length,10);
 assert.equal(isInsightContinuation('接着帮我看刚才那个问题吧'),true);
});

test('resolved continuation filters remain stable after repeated validation',()=>{
 const previous=plan([q('q1','智能体开发','salary',{province:['广东'],education:['本科'],experience:['1-3年']})]);
 const next={...plan([q('q1','智能体开发','salary',{province:[],city:[]})]),followup:true};
 const normalized=validateQueryPlan(next,{previous});
 assert.deepEqual(normalized.queries[0].filters,{education:['本科'],experience:['1-3年']});
 assert.deepEqual(validateQueryPlan(normalized,{previous}),normalized);
 assert.throws(()=>validateQueryPlan(plan([{...q('q1','智能体开发','distribution'),group:'experience',question:'智能体岗位的薪资分布'}])),/distribution_question/);
});

test('a duties question queries shared task labels before explanation',()=>{
 const p=validateQueryPlan({...plan([{...q('q1','爬虫工程师','count'),question:'爬虫工程师平时主要做哪些工作？'}]),background:['爬虫工程师的日常工作职责有哪些？']});
 assert.equal(p.queries.length,1);assert.equal(p.queries[0].metric,'tasks');assert.equal(p.background.length,1);
});
test('two roles keep independent publications and query filters',async()=>{
 const repository=await fixture(),seen=[];
 const store={readiness:async p=>({status:'ready',publication:{role:p.role}}),query:async(p,pub)=>{seen.push([p.role,pub.role,p.queries[0].filters]);return [e(p.queries[0],p.role==='爬虫'?8:20)];}};
 const agent=createInsightQueryAgent({repository,store,workspace:{},collection:{}});
 const turn=await agent.run({message:'比较两个岗位'},{route:'career',plan:plan([q('q1','爬虫','salary',{city:['上海']}),q('q2','智能体开发','salary',{province:['广东']})])});
 assert.equal(turn.result.status,'ready');assert.deepEqual(turn.result.evidence.map(x=>x.statistics.median),[8,20]);assert.equal(seen[0][0],seen[0][1]);assert.deepEqual(seen[1][2],{province:['广东']});
});
test('one timed-out tool preserves other salary and explicitly marks the failed subquestion',async()=>{
 const agent=createInsightQueryAgent({repository:await fixture(),workspace:{},collection:{},store:{readiness:async()=>({status:'ready',publication:{}}),query:p=>{if(p.role==='爬虫')throw Error('模拟超时');return [e(p.queries[0],20)];}}});
 const turn=await agent.run({message:'比较薪资'},{route:'career',plan:plan([q('q1','爬虫'),q('q2','智能体开发')])});
 assert.equal(turn.result.status,'partial');assert.equal(turn.result.evidence.length,1);assert.equal(turn.result.coverage.find(x=>x.id==='q1').status,'failed');assert.match(turn.answer,/模拟超时/);assert.ok(!turn.blocks.some(b=>b.type==='metrics'));assert.match(turn.answer,/月薪中位数/);
});
test('wrong-role evidence is rejected before rendering while a correct sibling survives',async()=>{
 const agent=createInsightQueryAgent({repository:await fixture(),workspace:{},collection:{},store:{readiness:async()=>({status:'ready'}),query:p=>[{...e(p.queries[0],20),role:'智能体开发'}]}});
 const turn=await agent.run({message:'比较'},{route:'career',plan:plan([q('q1','爬虫'),q('q2','智能体开发')])});assert.deepEqual(turn.result.evidence.map(e=>e.id),['q2']);assert.match(turn.answer,/不一致/);
});
test('a missing role cannot block a ready role; continuation only queries remaining tasks',async()=>{
 const repository=await fixture();let ready=false;const queried=[];
 const store={readiness:async p=>({status:ready||p.role==='智能体开发'?'ready':'preparing',publication:{id:p.role+'-g',version:'model-v1',rules_hash:'rules-v1',revision:'1'}}),query:p=>{queried.push(p.role);return [e(p.queries[0],p.role==='爬虫'?8:20)];}};
 const options={repository,store,workspace:{},collection:{}},agent=createInsightQueryAgent(options);
 const first=await agent.run({message:'两岗比较'},{route:'career',plan:plan([q('q1','爬虫'),q('q2','智能体开发')])});assert.equal(first.result.evidence.length,1);assert.equal(first.result.status,'partial');
 ready=true;const next=await createInsightQueryAgent(options).run({conversationId:first.conversationId,message:'接着帮我看刚才那个问题吧'},{route:'career',resume_consultation:true});
 assert.equal(next.result.status,'ready');assert.equal(next.result.evidence.length,2);assert.deepEqual(queried,['智能体开发','爬虫']);assert.equal((await agent.continuation(first.conversationId)).pending,false);
});
test('interview searches are independent of classifier readiness and preserve source questions',async()=>{
 const agent=createInsightQueryAgent({repository:await fixture(),store:{readiness:()=>{throw Error('not called');}},workspace:{},collection:{},interviewStore:{search:async args=>({message:'同岗面经',sources:[{title:args.filters.roles[0],question_excerpts:['如何恢复断点？'],url:'https://www.nowcoder.com/discuss/123'}],interview_statistics:{eligible_posts:1}})}});
 const turn=await agent.run({message:'爬虫面试题'},{route:'career',plan:plan([q('q1','爬虫','interviews')])});assert.equal(turn.result.status,'ready');assert.match(turn.answer,/如何恢复断点/);assert.equal(turn.result.sources.length,1);
});
test('natural profile corrections route to matching, and cancellation persists without execution',async()=>{
 const repository=await fixture(),service=createCareerWorkspace({repository,catalog:async()=>({roles:[{role:'智能体开发',status:'ready'}]}),matching:{status:async()=>({runs:[]})}});
 const first=await service.run({message:'爬虫和智能体都试试',resume:'Python与Playwright开发实践，使用LangGraph构建工具调用原型。'},{workspace_operation:'matching',workspace_roles:['爬虫','智能体开发']});
 assert.equal(first.result.action.role,'智能体开发');assert.equal(first.result.gaps[0].code,'classifier_missing');
 const supplemented=await service.run({conversationId:first.conversationId,message:'我还做过Docker部署和断点续采。'},{workspace_operation:'matching',workspace_roles:[]});
 const saved=await repository.read(first.conversationId),payload=saved.state.workspace.actions.find(a=>a.id===supplemented.result.action.id).payload;
 assert.match(payload.resume,/Playwright/);assert.match(payload.resume,/Docker部署/);
 const cancel=await service.run({conversationId:first.conversationId,message:'先算了，我再了解了解，这些操作先别做。'});assert.match(cancel.answer,/已取消/);assert.equal((await repository.read(first.conversationId)).state.workspace.actions[0].status,'cancelled');
});
