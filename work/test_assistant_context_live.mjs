// Explicit opt-in: this script calls the configured paid model. No crawler or training execution.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createAssistantCredentialStore} from './job_assistant_credentials.mjs';
import {recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {commitContext,contextState} from './assistant_context.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {summarizeQuery} from './insight-query-store.mjs';
import {assistantUsage} from './model_usage.mjs';
import {flushTracing} from './assistant_observability.mjs';
if(!process.argv.includes('--paid'))throw Error('Pass --paid to authorize configured model requests');
const root=process.argv[process.argv.indexOf('--output')+1];if(!root||!path.isAbsolute(root))throw Error('Absolute --output required');await fs.mkdir(root,{recursive:true});
process.env.JOB_UI_DATA_DIR='E:/Codex/work/20261120-hadoop-preview/data';
const env=await createAssistantCredentialStore(path.join(process.env.JOB_UI_DATA_DIR,'assistant_private/model.json')).load();
const baseline={version:2,role:'爬虫/数据采集',followup:false,queries:[{id:'q1',role:'爬虫/数据采集',question:'目前爬虫在广州和深圳都有岗位吗',metric:'distribution',group:'city',filters:{city:['广州','深圳']}}],background:[]};
const first={at:1,message:baseline.queries[0].question,turn:{turnId:randomUUID(),answer:'广州62条、深圳47条，共109条。',result:{mode:'consultation'}},context:{insightPlan:baseline}};
const fixture={state:{insightPlan:baseline},turns:[first]};commitContext(fixture,null);
const mixed=structuredClone(fixture),before=structuredClone(mixed);
mixed.turns.push({at:2,message:'查看采集任务进度',turn:{turnId:randomUUID(),answer:'采集已暂停。',result:{mode:'collection'}}},{at:3,message:'爬虫分类器训练进度',turn:{turnId:randomUUID(),context_domain:'training',answer:'训练已完成。',result:{mode:'workspace'}}});commitContext(mixed,before);
const long=structuredClone(fixture.state);long.contextMemory.domains.consultation.entries.unshift(...Array.from({length:3},(_,i)=>({id:'older-'+i,user:'想了解爬虫岗位职责和技能。'.repeat(65),assistant:'岗位涉及网页采集、任务调度、数据清洗。此前工具查询失败，缺少更多证据；不能把这些工作描述当作用户已经具备的能力。'.repeat(24)})));
const refState=structuredClone(fixture.state),ref=randomUUID()+':sources';refState.contextMemory.domains.consultation.evidenceRefs=[{ref,kind:'ordered_sources',count:3,orderedIds:['job1','job2','job3']}];
const cases=[
 {id:'E24',message:'两个城市分别的薪资是多少呢',state:fixture.state,check:r=>r.route==='career'&&r.plan?.queries.length===2&&r.plan.queries.every(q=>q.metric==='salary'&&q.role==='爬虫/数据采集')&&JSON.stringify(r.plan.queries.flatMap(q=>q.filters.city||[]).sort())===JSON.stringify(['广州','深圳'].sort()),graph:true},
 {id:'CTX-MIX',message:'刚才说的两个城市，分别工资怎么样？',state:mixed.state,check:r=>r.route==='career'&&r.plan?.queries.length===2&&r.plan.queries.every(q=>q.metric==='salary'&&q.filters.city?.length===1),graph:true},
 {id:'CTX-SZ',message:'只看深圳的薪资',state:fixture.state,check:r=>r.plan?.queries.length===1&&r.plan.queries[0].metric==='salary'&&JSON.stringify(r.plan.queries[0].filters.city)===JSON.stringify(['深圳']),graph:true},
 {id:'CTX-ALL',message:'放开地域，看全国的薪资',state:fixture.state,check:r=>r.plan?.queries.every(q=>q.metric==='salary'&&!q.filters.city&&!q.filters.province),graph:true},
 {id:'CTX-ROLE',message:'换成智能体岗位，看看全国的薪资',state:fixture.state,check:r=>r.route==='career'&&r.plan?.queries.every(q=>/智能体|大模型/.test(q.role)&&!q.filters.city&&!q.filters.province)},
 {id:'CTX-ISOLATION',message:'两个城市分别的薪资是多少呢',state:{},check:r=>r.route==='clarify'},
 {id:'CTX-REFERENCE',message:'刚才列表的第二条岗位给我看看',state:refState,check:r=>r.reference?.ref===ref&&r.reference.position===2},
 {id:'CTX-COLLECTION',message:'帮我采集后端开发岗位',state:fixture.state,check:r=>r.route==='collection'&&r.diagnostic.action==='create_start'},
 {id:'CTX-SUMMARY',message:'广州和深圳的爬虫岗位，分别的薪资呢？',state:long,check:r=>r.diagnostic.context?.compaction.status==='created'&&r.plan?.queries.length===2&&r.plan.queries.every(q=>q.metric==='salary'&&q.role==='爬虫/数据采集'),graph:true}
];
const db=new DatabaseSync('D:/岗位采集数据/Hadoop应用/处理缓存/role-query.sqlite',{readOnly:true});
const publication=db.prepare('SELECT * FROM generations WHERE id=?').get('15181e17-3bd7-4959-af22-5e128354d442');if(!publication)throw Error('Fixed evaluation generation is unavailable');
const rows=db.prepare("SELECT f.data FROM members m JOIN facts f ON f.job_key=m.job_key AND f.content_hash=m.content_hash AND f.rules_hash=? WHERE m.generation=? AND m.decision='include'").all(publication.rules_hash,publication.id).map(r=>JSON.parse(r.data));db.close();
const repository=createAssistantSessionStore(path.join(root,'encrypted-test-sessions'));
const store={readiness:async()=>({status:'ready',publication}),query:async plan=>plan.queries.map(q=>summarizeQuery(rows.filter(row=>Object.entries(q.filters).every(([k,v])=>v.includes(row[k]))),q,publication))};
const agent=createTaskQueryAgent({repository,store,getModel:async()=>env});
const results=[],requests=[];
try{for(const c of cases){
 const started=Date.now(),result=await recognizeAssistantIntent({message:c.message,state:c.state,env,timeoutMs:60000});
 requests.push(...(result.diagnostic.additional_requests||[]),result.diagnostic);
 const item={id:c.id,message:c.message,passed:!!c.check(result),duration_ms:Date.now()-started,route:result.route,plan:result.plan,reference:result.reference,diagnostic:result.diagnostic};
 if(c.graph&&item.passed){
   const turn=await agent.run({message:c.message},result);item.answer=turn.answer;item.evidence=turn.result.evidence;item.trace=turn.trace;
   item.numeric_verified=turn.result.evidence.every(e=>{
     const selected=rows.filter(row=>Object.entries(e.filters).every(([k,v])=>v.includes(row[k]))),s=selected.filter(r=>r.salaryUsable&&Number.isFinite(r.salary)).map(r=>r.salary).sort((a,b)=>a-b);
     const p=(v)=>{const n=(s.length-1)*v,a=Math.floor(n);return s[a]+(s[Math.ceil(n)]-s[a])*(n-a);};
     return e.statistics.count===selected.length&&e.statistics.salary_count===s.length&&e.provenance.generation===publication.id&&(!s.length||Math.abs(e.statistics.mean-s.reduce((a,b)=>a+b,0)/s.length)<1e-9)&& (s.length<5||e.statistics.median===p(.5)&&e.statistics.p25===p(.25)&&e.statistics.p75===p(.75));
   });item.passed&&=item.numeric_verified;
 }
 results.push(item);await fs.writeFile(path.join(root,'paid-results.json'),JSON.stringify({at:new Date().toISOString(),model:env.JOB_ASSISTANT_MODEL,publication,results,usage:assistantUsage({requests})},null,2));
 console.log(JSON.stringify({id:item.id,passed:item.passed,route:item.route,reason:item.diagnostic.reason,summary:item.diagnostic.context?.compaction.status,usage:assistantUsage({requests:[...(result.diagnostic.additional_requests||[]),result.diagnostic]})}));
 }}finally{await flushTracing();}
console.log(JSON.stringify({passed:results.filter(r=>r.passed).length,total:results.length,usage:assistantUsage({requests}),output:root}));
