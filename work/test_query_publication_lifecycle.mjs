import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {openQueryDatabase,createInsightQueryStore} from './insight-query-store.mjs';
import {prepareRoleQueries} from './insight-query-worker.mjs';
import {queryFacts} from './insight-query-hadoop.mjs';
import {PROCESSING_HASH} from './job_processing_rules.mjs';
import {createInsightTrainingQueue} from './insight-training-queue.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createCareerWorkspace} from './career_workspace.mjs';
import {createInsightQueryAgent} from './insight-query-agent.mjs';

const root='E:/Codex/temp/20261122-publication-lifecycle';await fs.mkdir(root,{recursive:true});
async function fixture(){
  const dir=await fs.mkdtemp(root+'/test-'),database=dir+'/source.sqlite',source=new DatabaseSync(database),target=openQueryDatabase(dir+'/role-query.sqlite');
  source.exec("PRAGMA journal_mode=WAL;CREATE TABLE jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT);CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);INSERT INTO metadata VALUES('revision','0');CREATE TABLE tasks(task_id TEXT PRIMARY KEY,archived INTEGER);CREATE TABLE memberships(task_id TEXT,job_key TEXT);INSERT INTO tasks VALUES('task',0)");
  await fs.writeFile(dir+'/processing-storage.json',JSON.stringify({directory:dir}));
  let rev=0;const bump=()=>source.prepare("UPDATE metadata SET value=? WHERE key='revision'").run(String(++rev));
  const add=(from,to)=>{source.exec('BEGIN');for(let n=from;n<=to;n++){source.prepare('INSERT INTO jobs VALUES(?,?,?)').run('j'+String(n).padStart(5,'0'),'h'+n,JSON.stringify({job_name:'爬虫工程师',job_description:'负责网页采集、解析、调度和数据入库。'.repeat(8),salary:'15-25K/月',city:'深圳',company_name:'公司'+n}));source.prepare('INSERT INTO memberships VALUES(?,?)').run('task','j'+String(n).padStart(5,'0'));}bump();source.exec('COMMIT');};
  let calls=0;const model={role:'爬虫',version:'v1',sha256:'sha1',file:'fixture'};
  const matcher={metadata:model,match:()=>{calls++;return {decision:'include'};}};
  const prepare=extra=>prepareRoleQueries({source,target,models:[model],resolveMatcher:()=>matcher,...extra});
  const store=createInsightQueryStore({dataDir:dir,database,catalog:async()=>({roles:[{role:'爬虫',status:'ready'}]}),models:async()=>[model]});
  const ready=()=>store.readiness({role:'爬虫'},{schedule:false});
  const publication=()=>target.prepare('SELECT g.* FROM publications p JOIN generations g ON g.id=p.generation').get();
  return {dir,database,source,target,model,matcher,add,bump,prepare,store,ready,publication,calls:()=>calls,close(){store.close();source.close();target.close();}};
}

test('first publication, 1199/1200/1201 threshold, changed text reuse, new version and archival',async()=>{
  const f=await fixture();try{
    f.add(1,1000);assert.equal((await f.ready()).status,'preparing');
    assert.equal((await f.prepare())[0].classified,1000);const first=f.publication();assert.equal((await f.ready()).status,'ready');
    f.add(1001,1199);f.source.exec("UPDATE jobs SET content_hash='changed' WHERE job_key='j00001'");f.bump();
    assert.equal((await f.prepare())[0].policy.reason,'below_threshold');assert.equal(f.calls(),1000);assert.equal(f.publication().id,first.id);
    f.add(1200,1200);const refreshed=(await f.prepare())[0];assert.equal(refreshed.classified,201);assert.equal(refreshed.total,1200);assert.notEqual(f.publication().id,first.id);
    f.add(1201,1201);assert.equal((await f.prepare())[0].reused,true);assert.equal(f.calls(),1201);
    f.model.version='v2';assert.equal((await f.ready()).status,'preparing');assert.equal((await f.prepare())[0].classified,1201);
    const v2=f.publication();f.model.sha256='changed-model-sha';assert.equal((await f.ready()).status,'preparing');
    const newHash=(await f.prepare({resolveMatcher:()=>({metadata:f.model,match:()=>({decision:'exclude'})})}))[0];assert.equal(newHash.classified,1201);assert.equal(newHash.included,0);assert.notEqual(f.publication().id,v2.id);
    f.source.exec('UPDATE tasks SET archived=1');f.bump();assert.equal((await f.prepare())[0].total,0);assert.equal(f.publication().included,0);
  }finally{f.close();}
});

test('failed classification keeps publication; restart reuses committed decisions and publishes only a complete generation',async()=>{
  const f=await fixture();try{
    f.add(1,1000);await f.prepare();const first=f.publication();f.add(1001,1400);
    let n=0;const broken={metadata:f.model,match:()=>{if(++n===250)throw Error('simulated failure');return {decision:'include'};}};
    const failed=await f.prepare({resolveMatcher:()=>broken});assert.match(failed[0].error,/simulated/);assert.equal(f.publication().id,first.id);assert.equal((await f.ready()).status,'ready');
    const restarted=new DatabaseSync(f.database,{readOnly:true}),reopened=openQueryDatabase(f.dir+'/role-query.sqlite');
    try{const result=await prepareRoleQueries({source:restarted,target:reopened,models:[f.model],resolveMatcher:()=>f.matcher});assert.equal(result[0].classified,200);assert.equal(result[0].included,1400);}finally{restarted.close();reopened.close();}
    assert.notEqual(f.publication().id,first.id);
  }finally{f.close();}
});

test('Hadoop failure blocks first publication and skips expensive preparation below threshold',async()=>{
  const f=await fixture();try{
    f.add(1,10);let batches=0;
    await assert.rejects(f.prepare({hadoop:true,prepareFacts:async()=>{throw Error('Hadoop offline');}}),/Hadoop offline/);
    assert.equal(f.publication(),undefined);assert.equal((await f.ready()).status,'preparation_failed');
    const prepareFacts=async({source,target})=>{batches++;const save=target.prepare('INSERT OR IGNORE INTO facts VALUES(?,?,?,?)');for(const r of source.prepare('SELECT * FROM jobs').all())save.run(r.job_key,r.content_hash,PROCESSING_HASH,JSON.stringify(queryFacts(JSON.parse(r.raw))));};
    await f.prepare({hadoop:true,prepareFacts});f.add(11,11);await f.prepare({hadoop:true,prepareFacts});assert.equal(batches,1);
  }finally{f.close();}
});

test('a failed role does not prevent another classifier from publishing',async()=>{
  const f=await fixture();try{f.add(1,10);const models=[f.model,{...f.model,role:'后端开发'}];const result=await f.prepare({models,resolveMatcher:m=>({metadata:m,match:()=>{if(m.role==='爬虫')throw Error('bad model');return {decision:'include'};}})});assert.ok(result[0].error);assert.equal(result[1].included,10);assert.equal(f.target.prepare('SELECT role FROM publications').get().role,'后端开发');}finally{f.close();}
});

test('training queue exposes actual annotation progress and triggers data preparation only on acceptance',async()=>{
  const dir=await fs.mkdtemp(root+'/queue-');let stage='labeling',qualified=0;
  const approved={schema:{retrieval:{skill_keywords:['数据解析']}},notes:'用户输入的岗位检索关键词：爬虫'};
  const service={credentials:{status:async()=>({configured:true})},schemas:{status:async()=>({approved})},status:async()=>({credentials:{configured:true}}),previewSampling:async()=>({canStart:true}),start:async()=>({id:'r'}),run:async()=>({status:stage,labeled:253,sampled:500,eligible:stage==='completed',promptTokens:10,completionTokens:5})};
  const queue=createInsightTrainingQueue({directory:dir,service,pollMs:5,onQualified:async role=>{assert.equal(role,'爬虫');qualified++;}});
  const job=await queue.enqueue({taskId:'all',inputFile:'kb://all',role:'爬虫',keywords:'爬虫',rows:1000});await queue.start(job.id,{confirmed:true});
  const wait=async predicate=>{for(let i=0;i<200;i++){const list=await queue.list();if(predicate(list))return list;await new Promise(r=>setTimeout(r,5));}throw Error('queue timeout');};
  assert.deepEqual((await wait(l=>l.jobs[0].progress?.done===253)).jobs[0].progress,{done:253,total:500,phase:'标注'});assert.equal(qualified,0);
  stage='training';assert.equal((await wait(l=>l.jobs[0].status==='training')).jobs[0].progress,null);stage='completed';await wait(l=>!l.busy);assert.equal(qualified,1);
  const rejected=createInsightTrainingQueue({directory:dir+'-reject',pollMs:5,service:{...service,run:async()=>({status:'completed',eligible:false})},onQualified:async()=>{qualified++;}});
  const other=await rejected.enqueue({taskId:'all',inputFile:'kb://all',role:'爬虫',keywords:'爬虫',rows:1000});await rejected.start(other.id,{confirmed:true});for(let i=0;i<100&&(await rejected.list()).busy;i++)await new Promise(r=>setTimeout(r,5));assert.equal((await rejected.list()).jobs[0].status,'rejected');assert.equal(qualified,1);
});

test('workspace distinguishes trained classifier from query-ready data; persisted question resumes after publication',async()=>{
  const f=await fixture();try{
    f.add(1,10);const repository=createAssistantSessionStore(f.dir+'/sessions',{protect:async(_mode,s)=>s});
    const workspace=createCareerWorkspace({repository,catalog:async()=>({roles:[]}),queryReadiness:()=>f.ready()});
    const agent=createInsightQueryAgent({repository,store:{readiness:()=>f.ready(),query:f.store.query},workspace,collection:{prepare:()=>{throw Error('must not collect');}}});
    const plan={version:2,role:'爬虫',followup:false,background:[],queries:[{id:'q1',role:'爬虫',question:'爬虫岗位薪资怎么样',metric:'salary',group:'none',filters:{}}]};
    const turn=await agent.run({message:'爬虫岗位薪资怎么样'},{route:'career',plan});assert.equal(turn.result.status,'partial');assert.equal((await agent.continuation(turn.conversationId)).ready,false);
    assert.equal((await workspace.status(turn.conversationId)).artifacts[0].status,'preparing_data');
    await f.prepare();assert.equal((await workspace.status(turn.conversationId)).artifacts[0].status,'completed');
    const restarted=createInsightQueryAgent({repository,store:{readiness:()=>f.ready(),query:f.store.query},workspace});assert.equal((await restarted.continuation(turn.conversationId)).ready,true);
    const result=await restarted.run({conversationId:turn.conversationId,message:'继续回答原问题'},{route:'career',resume_consultation:true});assert.equal(result.result.status,'ready');assert.equal(result.result.evidence[0].statistics.count,10);assert.match(result.answer,/数据截至/);assert.equal((await restarted.continuation(turn.conversationId)).pending,false);
    assert.equal(f.calls(),10);
  }finally{f.close();}
});
