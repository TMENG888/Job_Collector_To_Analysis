import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {validateRecognizedIntent,intentPrompt} from './job_assistant_intent_api.mjs';
import {queryConversationUsage,validateUsageQuery} from './assistant_usage_query.mjs';
import {createCareerWorkspace} from './career_workspace.mjs';
import {commitContext,contextState} from './assistant_context.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createResumeMatching} from './resume_matching.mjs';
import {createInsightTrainingQueue} from './insight-training-queue.mjs';

const usage=(input,output,estimate)=>({input,output,estimate,unknown:0,unpriced:0});
function fixture(){
 const record={id:randomUUID(),state:{history:[],filters:{},workspace:{actions:[],artifacts:[]}},turns:[]};
 const add=(id,at,u,result={},domain='consultation')=>record.turns.push({at,message:'test',turn:{turnId:id,usage:u,result,context_domain:domain}});
 add('q1',1,usage(100,20,.00056),{evidence:[{id:'q1'}]});
 const action={id:'a1',operation:'matching',role:'智能体',createdAt:2,status:'submitted',receipt:{id:'m1'}};
 add('p1',2,usage(50,10,.00028),{action},'matching');
 add('confirm',3,undefined,{action},'matching');record.state.workspace.actions=[action];record.state.workspace.matchingId='m1';
 const runs=[{id:'m1',status:'completed',role:'智能体',createdAt:2,usage:usage(1000,200,.0056),operationUsage:usage(1000,200,.0056)},{id:'foreign',createdAt:99,usage:usage(99999,99999,999)}];
 return {record,add,runs,repository:{readTurn:async()=>{throw Error('missing')}},matching:{status:async()=>({runs})},training:{list:async()=>({jobs:[]})}};
}
const query={scope:'latest',categories:['consultation','matching']};
test('explicit fee intent is read-only, validates scope and rejects cross-session fields',()=>{
 assert.match(intentPrompt,/type.*usage/);const s=validateRecognizedIntent({type:'usage',...query},{message:'刚才查岗位和补充简历分别花了多少钱？'});
 assert.equal(s.workspace_operation,'usage');assert.equal(s.route,'career');assert.deepEqual(s.usage_query,query);
 for(const value of [{...query,conversationId:'other'},{...query,scope:'global'},{...query,categories:['salary']},{...query,categories:['matching','matching']}])assert.throws(()=>validateUsageQuery(value),/invalid_usage_query/);
 assert.throws(()=>validateRecognizedIntent({type:'usage',...query,execute:true},{message:'费用'}),/invalid_usage_query/);
});
test('E17 returns both operation costs once, without unrelated runs or duplicated operationUsage',async()=>{
 const f=fixture(),before=structuredClone(f.record);const r=await queryConversationUsage({...f,query});
 assert.equal(r.status,'ready');assert.equal(r.usage_report.items.length,2);assert.equal(r.usage_report.totals.input,1150);assert.ok(Math.abs(r.usage_report.totals.known-.00644)<1e-12);
 assert.match(r.message,/岗位查询/);assert.match(r.message,/简历匹配/);assert.match(r.message,/0.005880/);assert.doesNotMatch(r.message,/99999/);assert.deepEqual(f.record,before);
 assert.doesNotMatch(r.message,/\|\n\n\|/);
});
test('latest matching selects the update even after viewing candidates; totals retain both runs',async()=>{
 const f=fixture(),a={id:'a2',operation:'matching',status:'submitted',receipt:{id:'m2'},createdAt:4};f.record.state.workspace.actions.push(a);f.add('p2',4,usage(20,5,.00012),{action:a},'matching');
 f.runs.push({id:'m2',parentId:'m1',createdAt:4,status:'failed',usage:usage(200,50,.0012)});
 f.add('read',6,usage(10,5,.00008),{},'matching');
 const r=await queryConversationUsage({...f,query:{scope:'latest',categories:['matching']}});assert.equal(r.usage_report.items.length,1);assert.equal(r.usage_report.items[0].id,'m2');assert.match(r.message,/补充/);assert.equal(r.usage_report.totals.input,220);
 const all=await queryConversationUsage({...f,query:{scope:'conversation',categories:[]}});assert.equal(all.usage_report.totals.input,1380);assert.equal(all.usage_report.items.filter(i=>i.id==='m1').length,1);
});
test('missing and unknown usage remain unavailable, and failures still carry recorded cost',async()=>{
 const f=fixture();f.runs[0].usage={input:100,output:5,estimate:.001,unknown:1};const r=await queryConversationUsage({...f,query});assert.equal(r.status,'partial');assert.match(r.message,/未完整记录/);
 f.runs.length=0;const lost=await queryConversationUsage({...f,query});assert.match(lost.message,/未完整记录/);
 const empty=await queryConversationUsage({...fixture(),query:{scope:'latest',categories:['training']}});assert.deepEqual(empty.usage_report.missing,['training']);assert.match(empty.message,/不按零费用/);
});
test('archived consultations are read without reading any other session and training parts sum once',async()=>{
 const f=fixture();f.record.archiveIds=['old'];f.repository.readTurn=async(id,tid)=>{assert.equal(id,f.record.id);assert.equal(tid,'old');return {at:0,turn:{turnId:'old',usage:usage(30,10,.0002),context_domain:'consultation'}};};
 f.record.state.workspace.artifacts=[{kind:'training',jobId:'t1',createdAt:4}];f.training.list=async()=>({jobs:[{id:'t1',status:'completed',schemaUsage:usage(100,100,.0012),labelUsage:usage(500,100,.00067)}]});
 const all=await queryConversationUsage({...f,query:{scope:'conversation',categories:[]}});assert.equal(all.usage_report.totals.input,1780);assert.equal(all.usage_report.items.filter(i=>i.category==='training').length,1);
});
test('workspace usage branch preserves consultation context, adds trace, bills current intent separately',async()=>{
 const f=fixture();commitContext(f.record,null);const before=contextState(f.record.state);let saved;
 const repo={...f.repository,read:async()=>structuredClone(f.record),write:async r=>{commitContext(r,f.record);saved=r;},withLock:async(id,fn)=>fn(),metadata:r=>({id:r.id})};
 const service=createCareerWorkspace({...f,repository:repo,catalog:()=>{throw Error('must not read catalog')},rows:()=>{throw Error('must not train')}});
 const semantic=validateRecognizedIntent({type:'usage',...query},{message:'刚才查岗位和补充简历分别花了多少钱？',diagnostic:{http_status:200,provider:'deepseek',model:'deepseek-flash',prompt_tokens:100,completion_tokens:30}});
 const turn=await service.run({conversationId:f.record.id,message:semantic.message},semantic);
 assert.equal(turn.trace[0].tool,'conversation_usage');assert.equal(turn.result.operation,'usage');assert.equal(turn.usage.input,100);assert.equal(turn.result.usage_report.totals.input,1150);assert.deepEqual(contextState(saved.state),before);
});
test('usage readers retain older matching revisions and retired training without changing their state',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'usage-read-')),id=randomUUID();await fs.mkdir(path.join(dir,'runs',id),{recursive:true});
 const run={id,status:'profiling',usage:usage(50,10,.00028)};const file=path.join(dir,'runs',id,'state.json');await fs.writeFile(file,JSON.stringify(run));
 const m=createResumeMatching({directory:dir});assert.equal((await m.usageRecords([id,id]))[0].usage.input,50);assert.deepEqual(JSON.parse(await fs.readFile(file)),run);
 const queueFile=path.join(dir,'state.json'),saved={version:1,jobs:[{id:'retired',status:'training',schemaUsage:usage(10,2,.000056)}]};await fs.writeFile(queueFile,JSON.stringify(saved));
 const q=createInsightTrainingQueue({directory:dir,isRetired:()=>true});assert.equal((await q.usageRecords(['retired']))[0].schemaUsage.input,10);assert.deepEqual(JSON.parse(await fs.readFile(queueFile)),saved);
});
