import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {validateCareerPlan} from './career_plan_contract.mjs';
import {validateRecognizedIntent,recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {consultationRoleOptions} from './consultation-role-options.mjs';
import {verifyCareerSelection,createMixedCareerAgent} from './mixed-career-agent.mjs';
import {openQueryDatabase,readPublishedCandidates} from './insight-query-store.mjs';
import {assistantUsage} from './model_usage.mjs';
import {commitContext} from './assistant_context.mjs';
const message='按我的经历，在广州做爬虫和去深圳做爬虫哪个更现实？我还没毕业，不想一上来就承担整个项目，工资也别太低。帮我各找几个，再说说怎么选。';
const catalog={roles:[{role:'爬虫/数据采集',status:'ready'},{role:'智能体/大模型应用',status:'ready'}]},options=consultationRoleOptions(catalog);
const input=()=>({type:'career_plan',targets:[options[0],options[0]].map((o,i)=>({id:'t'+(i+1),role:o.name,role_id:o.role_id,filters:{city:[i?'深圳':'广州']},count:3,market_metrics:['salary'],market_when:'if_needed'})),preferences:{student:'还没毕业',avoid_full_ownership:'不想一上来就承担整个项目',salary:'工资也别太低'}});
const validated=()=>validateCareerPlan(input(),{message,roleOptions:options});
test('single-direction contract requires personal tasks, preserves per-target scope, no assumed salary or experience cutoff',()=>{
 const cross=input();cross.targets[1].role=options[1].name;cross.targets[1].role_id=options[1].role_id;assert.throws(()=>validateCareerPlan(cross,{message,roleOptions:options}),/single_profile_direction/);
 const p=validated();assert.equal(p.tasks.length,8);assert.deepEqual(p.targets.map(t=>t.filters),[{city:['广州']},{city:['深圳']}]);
 for(const t of p.targets){assert.deepEqual(p.tasks.find(s=>s.id===t.id+'_match').depends_on,['profile']);assert.deepEqual(p.tasks.find(s=>s.id===t.id+'_verify').depends_on,[t.id+'_match']);}
 assert(validateRecognizedIntent(input(),{message,roleOptions:options}).career_plan);
 const v=input();v.targets[0].filters.experience=['在校/应届'];assert.throws(()=>validateCareerPlan(v,{message,roleOptions:options}),/经验筛选不再接受/);
 v.targets[0].filters={city:['汕头']};assert.throws(()=>validateCareerPlan(v,{message,roleOptions:options}),/region/);
});
test('personal background alone does not divert a market salary question',()=>{
 const text='我还没毕业，深圳应届智能体岗位平均工资多少';
 const p={version:2,role:options[1].name,followup:false,queries:[{id:'q1',role:options[1].name,role_id:options[1].role_id,metric:'salary',group:'none',filters:{city:['深圳'],employment_type:['应届']},question:text}],background:[]};
 assert.equal(validateRecognizedIntent({type:'consultation',relation:'new',plan:p},{message:text,roleOptions:options}).plan.queries[0].metric,'salary');
});
test('repair cannot introduce targets absent from the rejected personal plan; all requests are charged',async()=>{
 let count=0;const result=await recognizeAssistantIntent({message,catalog,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'},fetcher:async(_url,args)=>{
   count++;const payload=JSON.parse(args.body);if(count===2)assert.match(payload.messages[1].content,/invalid_career_plan/);
   return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(count===1?{type:'career_plan',targets:[]}:input())}}],usage:{prompt_tokens:10,completion_tokens:5}});
 }});
 assert.equal(count,2);assert.equal(result.route,'clarify');assert.equal(result.diagnostic.error_code,'intent_invalid_plan');assert.equal(assistantUsage({requests:[...result.diagnostic.additional_requests,result.diagnostic]}).input,20);
});
const job={key:'j',job_name:'Python实习生',description:'在校生。协助开发，熟悉Python。',salary_raw:'150/天',salaryUsable:true};
const selection=()=>({key:'j',student:{status:'supported',quote:'在校生'},ownership:{status:'supported',quote:'协助开发'},matches:[{skill:'Python',profile_quote:'Python',jd_quote:'熟悉Python'}],gaps:[{text:'日薪是否接受需确认',jd_quote:'150/天'}],reason:'有技能依据'});
test('verify all source fields, reject forged references per job, cap count without dropping valid peers',()=>{
 const valid=selection(),forged={...selection(),key:'fake'},duplicate=selection();
 const v=verifyCareerSelection({selected:[forged,valid,duplicate],limitation:''},{jobs:[job],profileText:'Python',target:{count:1},preferences:{student:'未毕业'}});
 assert.equal(v.selected.length,1);assert.equal(v.rejected.length,2);
 const conflict=selection();conflict.student={status:'conflict',quote:'在校生'};assert.equal(verifyCareerSelection({selected:[conflict],limitation:''},{jobs:[job],profileText:'Python',target:{count:1},preferences:{student:'未毕业'}}).selected.length,0);
});
test('published candidate reads honor scope and skip changed raw bodies',async()=>{
 const root='E:/Codex/temp/20261126-mixed-career-plan/'+randomUUID();await fs.mkdir(root,{recursive:true});
 const file=root+'/query.sqlite',source=root+'/source.sqlite',db=openQueryDatabase(file),raw=new DatabaseSync(source);
 raw.exec('CREATE TABLE jobs(job_key TEXT,content_hash TEXT,raw TEXT)');
 for(const [key,city,hash] of [['one','广州','h'],['two','深圳','h'],['changed','广州','new']]){db.prepare('INSERT INTO members VALUES(?,?,?,?)').run('gen',key,'h','include');db.prepare('INSERT INTO facts VALUES(?,?,?,?)').run(key,'h','r',JSON.stringify({city}));raw.prepare('INSERT INTO jobs VALUES(?,?,?)').run(key,hash,JSON.stringify({job_name:'Python',job_description:'正文',salary:'10K'}));}db.close();raw.close();
 const result=readPublishedCandidates({filename:file,database:source,publication:{id:'gen',rules_hash:'r'},filters:{city:['广州']}});assert.equal(result.jobs.length,1);assert.equal(result.jobs[0].key,'one');assert.equal(result.changed,1);
});
test('real LangGraph executes dependencies, isolates missing target, keeps profile and records both context domains',async()=>{
 const plan=validated();plan.targets.forEach(t=>t.count=1);const record={id:randomUUID(),state:{workspace:{matchingId:'saved',matchingFilters:{city:['汕头']}}},turns:[],updated:1};let saved,stats=0,gap=0;
 const workspaceBefore=structuredClone(record.state.workspace),repository={withLock:(_id,fn)=>fn(),read:async()=>record,write:async r=>{commitContext(r,null);saved=r;},metadata:r=>({id:r.id})};
 const agent=createMixedCareerAgent({repository,matching:{currentProfile:async()=>({version:'v1',profile:{skills:[{name:'Python',evidence:'Python'}]}})},store:{matchingCandidates:async t=>t.id==='t1'?{status:'ready',jobs:[job],publication:{id:'g',version:'v:h'}}:{status:'classifier_missing'},query:async()=>{stats++;return [];}},workspace:{prepareMatchingGap:async()=>{gap++;return {message:'需要准备第二方向分类器'};}},modelFactory:()=>({request:async(_prompt,data)=>data.jobs?{selected:[selection()],limitation:''}:{opening:'按当前岗位先考虑广州。',advice:'另一方向需要补齐数据。'},status:async()=>({usage:{requests:2,input:1,output:1,estimate:.1}})})});
 const turn=await agent.run({conversationId:record.id,message},{career_plan:plan});
 assert.equal(turn.execution,'langgraph');assert.equal(stats,0);assert.equal(gap,1);assert.deepEqual(record.state.workspace,workspaceBefore);
 assert.equal(turn.result.sources.length,1);assert(turn.trace.some(s=>s.node==='t1_market'&&s.status==='skipped'));
 assert.equal(saved.state.contextMemory.domains.matching.entries.length,1);assert.equal(saved.state.contextMemory.domains.consultation.entries.length,1);
 assert(!turn.answer.includes('汕头'));
 assert.equal(saved.state.userTasks.tasks[turn.user_task.id].needs.find(n=>n.target?.filters.city?.includes('广州')).status,'completed');
 assert.equal(saved.state.userTasks.tasks[turn.user_task.id].needs.find(n=>n.target?.filters.city?.includes('深圳')).status,'pending');
 assert.equal(turn.requirement_check.status,'partial');
});
test('mixed plan uses dual retrieval, verifies full JD before recommendation and accounts embedding usage',async()=>{
 const plan=validated();plan.targets=plan.targets.slice(0,1);plan.tasks=plan.tasks.filter(t=>!t.target||t.target==='t1').map(t=>({...t,depends_on:t.depends_on.filter(id=>!id.startsWith('t2_'))}));plan.targets[0].count=1;
 const record={id:randomUUID(),state:{workspace:{matchingId:'saved'}},turns:[],updated:1},calls=[];
 const repository={withLock:(_id,fn)=>fn(),read:async()=>record,write:async()=>{},metadata:r=>({id:r.id})};
 const agent=createMixedCareerAgent({repository,matching:{currentProfile:async()=>({version:'v1',profile:{skills:[{name:'Python',evidence:'Python'}]}}),retrieveCandidates:async()=>{calls.push('retrieve');return {ranked:[{...job,rank:1}],performance:{engine:'resume-dual-evidence-v1',unindexed_rows:2}};},retrievalUsage:async()=>({requests:1,input:10,output:0,estimate:.01,unknown:0})},store:{matchingCandidates:async()=>({status:'ready',jobs:[job],publication:{id:'g',version:'v:h'}}),query:async()=>[]},modelFactory:()=>({request:async(prompt,data)=>{
   if(prompt.includes('岗位要求分类抽取器')){calls.push('requirements');return {jobs:[{key:'j',qualifications:[],qualities:[],requirements:[{id:'r1',requirement:'Python',kind:'skill',optional:false,evidence_id:'E1'}]}]};}
   if(prompt.includes('简历证据核验员')){calls.push('judgment');return {jobs:[{key:'j',qualifications:[],summary:'有证据',items:[{id:'r1',status:'met',resume_evidence:'Python',reason:'有Python证据'}]}]};}
   if(data.jobs){calls.push('selection');return {selected:[selection()],limitation:''};}
   return {opening:'有匹配岗位。',advice:'确认在读条件。'};
 },status:async()=>({usage:{requests:4,input:1,output:1,estimate:.1}})})});
 const turn=await agent.run({conversationId:record.id,message},{career_plan:plan});assert.deepEqual(calls,['retrieve','requirements','judgment','selection']);assert.equal(turn.result.sources.length,1);assert.equal(turn.result.targets[0].coverage.j.complete,true);assert.equal(turn.usage.input,11);assert.equal(turn.usage.estimate,.11);assert.match(turn.result.targets[0].limitation,/2条岗位/);
});
