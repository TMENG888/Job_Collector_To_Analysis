import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {composeConsultationAnswer,renderConsultationAnswer} from './consultation-answer.mjs';
import {presentationEvidence} from './insight-keyword-presentation.mjs';
import {createTargetTrainingReadiness} from './target-training-readiness.mjs';
import {createInsightTrainingQueue} from './insight-training-queue.mjs';
import {createConsultationPreparation} from './consultation-preparation.mjs';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {uniqueRoleName} from './role-name-identity.mjs';
import {preparationCardHtml} from '../job_collector_ui/public/consultation-preparation.js';
import {reviewConsultationGoals} from './consultation-goal-review.mjs';
import {beginUserTask,mergeConsultationPending,restoreConsultation,queryIdentity} from './assistant_user_tasks.mjs';
const query=(id,role,metric='skills')=>({id,role,metric,group:'none',filters:{},question:'读取辅助证据',keyword_view:'wordcloud'});
const plan=()=>({version:2,role:'比较方向',followup:false,queries:[query('q1','AI 全栈'),query('q2','智能体开发')],background:[],answer_goals:[{id:'g1',kind:'relationship',question:'AI 全栈和智能体开发有什么重合的技能或者业务',query_ids:['q1','q2']}]});
const evidence=q=>({...q,items:[{name:'Python',count:5}],statistics:{count:10,tagged_count:10},provenance:{generation:'v',revision:'1'}});
const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'test',JOB_ASSISTANT_API_KEY:'test'};
test('goal semantics override auxiliary overview wording and stale chart choices',()=>{
 const p=validateQueryPlan(plan());assert(p.queries.every(q=>q.keyword_view==='text'));
 const rows=presentationEvidence(plan().queries.map(evidence),p);assert(rows.every(e=>e.keyword_view==='text'));
 p.answer_goals[0].kind='overview';p.queries[0].keyword_view='wordcloud';assert.equal(validateQueryPlan(p).queries[0].keyword_view,'wordcloud');
 p.answer_goals[0].kind='relationship';p.queries[0].keyword_chart_requested=true;assert.equal(validateQueryPlan(p).queries[0].keyword_view,'wordcloud');
 for(const patch of [{query_ids:['q9']},{kind:'guess'},{query_ids:['q1']}]){const bad=plan();Object.assign(bad.answer_goals[0],patch);assert.throws(()=>validateQueryPlan(bad),/answer_goal/);}
});
test('missing comparison evidence blocks model composition and cannot be replaced by a disclaimer',async()=>{
 const p=validateQueryPlan(plan()),rows=[evidence(p.queries[1])];let requests=0;
 const blocks=await composeConsultationAnswer({message:p.answer_goals[0].question,plan:p,evidence:rows,env,requests:[],fetcher:async()=>{requests++;throw Error('must not compose one-sided comparison');}});
 assert.equal(requests,0);assert.equal(blocks.length,1);assert.match(blocks[0].text,/AI 全栈.*尚未齐备/);assert(blocks[0].incomplete);
 const unsafe=renderConsultationAnswer({blocks:[{type:'text',text:'只有单侧证据，但通常两者都做知识库。',refs:['q2']},{type:'chart',ref:'q2'}]},{plan:p,evidence:rows});
 assert.doesNotMatch(JSON.stringify(unsafe),/知识库|selected_chart/);
});
test('independent complete goals remain answerable without exposing blocked comparisons to composition',async()=>{
 const p=plan();p.queries.push({id:'q3',role:'智能体开发',question:'薪资',metric:'salary',group:'none',filters:{}});p.answer_goals.push({id:'g2',kind:'fact',question:'该方向的薪资情况',query_ids:['q3']});
 let context;const rows=[evidence(p.queries[1]),{...evidence(p.queries[2]),statistics:{count:10,salary_count:10,median:20}}];
 const result=await composeConsultationAnswer({message:'重合能力及薪资',plan:validateQueryPlan(p),evidence:rows,env,requests:[],fetcher:async(_url,args)=>{context=JSON.parse(JSON.parse(args.body).messages[1].content);return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({blocks:[{type:'text',text:'薪资中位数为{{q3.median}}K/月。',refs:['q3']}]})}}],usage:{prompt_tokens:1,completion_tokens:1}});}});
 assert.deepEqual(context.query_results.map(e=>e.id),['q3']);assert.equal(context.message,'该方向的薪资情况');assert(result.some(b=>b.incomplete));assert.match(result[0].text,/20K/);
});
test('format-equivalent evaluated role links original training, including old unconfirmed duplicate cards',async()=>{
 const root='E:/Codex/temp/20261212-consultation-goals';await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(root+'/case-');
 const versions={scope:'s',schema:'schema-hash',index:239,extractor:'x',embedding:'e',policy:'p'};
 const saved={role:'AI全栈',sufficient:true,canPrepare:true,status:'ready',checkedAt:'2026-12-11T09:50:42Z',candidates:13071,usable:178657,coverage:{pending:0},annotationReadiness:{ready:true},versions};
 const put=async(role,value)=>{const file=path.join(dir,'saved',createHash('sha256').update(JSON.stringify(role)).digest('hex'),'latest.json');await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(value));};
 await put(saved.role,saved);await put('AI 全栈',{role:'AI 全栈',status:'sources_possible'});
 let paid=0;const forbidden=async()=>{paid++;throw Error('must not evaluate or train');};
 const service={schemas:{status:async(_scope,role)=>({approved:role===saved.role?{id:'schema',sha256:'schema-hash'}:null})},samplingIdentity:async()=>({versions,threshold:.36}),prepareSampling:forbidden,start:forbidden};
 const reader=createTargetTrainingReadiness({directory:path.join(dir,'saved'),service,modelFactory:forbidden});
 const job={id:'original',role:saved.role,inputFile:'kb://all',trainingScope:'all',sampleCount:500,schemaId:'schema',status:'needs_validation',message:'15391条待处理',updatedAt:'2026-12-11T02:45:00Z'};
 await fs.mkdir(path.join(dir,'queue'));await fs.writeFile(path.join(dir,'queue/state.json'),JSON.stringify({version:1,jobs:[job]}));
 const training=createInsightTrainingQueue({directory:path.join(dir,'queue'),service,readAssessment:r=>reader.readSaved(r)}),records=new Map();
 const repository={read:async id=>structuredClone(records.get(id)),write:async r=>records.set(r.id,structuredClone(r)),withLock:async(id,fn)=>fn(),metadata:r=>({id:r.id})};
 const prep=createConsultationPreparation({directory:path.join(dir,'cards'),repository,training,savedProbe:r=>reader.readSaved(r),store:{readiness:async()=>({status:'classifier_missing'})},sourceProbe:forbidden,candidateProbe:forbidden});
 const queries=validateQueryPlan(plan()).queries;await repository.write({id:'chat',turns:[],state:{preparationConsultations:{task:{pending:{taskId:'task',plan:{queries}}}}}});
 const card=await prep.propose({conversationId:'chat',taskId:'task',role:'AI 全栈',queries:[queries[0]],readiness:{status:'classifier_missing'}});
 assert.equal(card.role,'AI全栈');assert.equal(card.trainingJobId,'original');assert.equal(card.link.trainingStatus,'awaiting_confirmation');assert.equal(card.pool.candidates,13071);assert.equal(card.confirmationStage,null);assert.equal(paid,0);
 const html=preparationCardHtml(card);assert.match(html,/13,071.*已达标/);assert.doesNotMatch(html,/处理流程|历史相关检索词|复用本机|15391|data-preparation-training-progress/);
 const again=await prep.propose({conversationId:'chat',taskId:'task',role:'AI 全栈',queries:[queries[0]],readiness:{status:'classifier_missing'}});assert.equal(again.id,card.id);
 const agent=createTaskQueryAgent({reviewGoals:async({plan})=>plan,repository,preparation:prep,workspace:{},collection:{},getModel:async()=>env,fetcher:forbidden,
  selectRoles:async()=>[{target:'AI 全栈',status:'unmatched',role_id:null},{target:'智能体开发',role:'智能体开发',status:'matched',role_id:'role_12345678901234567890'}],
  store:{roleOptions:async()=>[],readiness:async()=>({status:'ready',publication:{id:'v'}}),query:async p=>p.queries.map(evidence)}});
 const turn=await agent.run({message:plan().answer_goals[0].question},{route:'career',plan:plan()});
 assert.equal(turn.result.action.trainingJobId,'original');assert.equal(turn.result.action.link.trainingStatus,'awaiting_confirmation');assert(!turn.blocks.some(b=>b.type==='chart'));assert.doesNotMatch(turn.answer,/Python|知识库|通常|推断/);assert.equal(turn.result.status,'partial');assert.equal(paid,0);
});
test('name normalization is formatting-only and does not merge scopes or ambiguous names',()=>{
 assert.equal(uniqueRoleName('ＡＩ 全栈',['AI全栈']),'AI全栈');assert.equal(uniqueRoleName('ai全栈',['AI全栈']),'AI全栈');
 assert.equal(uniqueRoleName('AI全栈开发',['AI全栈']),'AI全栈开发');assert.equal(uniqueRoleName('C++',['C#']),'C++');
 assert.equal(uniqueRoleName('AI  全栈',['AI全栈','AI 全栈']),'AI  全栈');
});
test('independent goal reviewer preserves query scope and replaces an auxiliary overview choice',async()=>{
 let context;const p=plan();p.answer_goals[0].kind='overview';
 const reviewed=await reviewConsultationGoals({message:'原始目标',plan:p,env,requests:[],fetcher:async(_url,args)=>{
  context=JSON.parse(JSON.parse(args.body).messages[1].content);
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({answer_goals:plan().answer_goals,explicit_wordcloud_queries:[]})}}],usage:{prompt_tokens:1,completion_tokens:1}});
 }});
 assert.equal(context.message,'原始目标');assert.equal(context.answer_goals,undefined);assert.equal(context.queries[0].question,undefined);
 assert.deepEqual(reviewed.queries.map(({keyword_view,keyword_chart_requested,...q})=>q),p.queries.map(({keyword_view,...q})=>q));assert(reviewed.queries.every(q=>q.keyword_view==='text'));
});
test('appending and resuming keep all comparison dependencies even when one is independently completed',()=>{
 const p=plan(),state={},first=beginUserTask(state,{message:'对照',queries:p.queries});
 first.task.needs.find(n=>n.key===queryIdentity(p.queries[1])).status='completed';
 first.task.consultation={pending:{taskId:first.id,plan:{...p,queries:[p.queries[0]]},originalPlan:p,tasks:[p.queries[0]],completed:[evidence(p.queries[1])]},plan:p};
 const extra={...query('q1','其他方向'),metric:'count',keyword_view:undefined},ep={...p,queries:[extra],answer_goals:[{id:'g1',kind:'fact',question:'独立数量',query_ids:['q1']}]};
 const second=beginUserTask(state,{link:{action:'append',task_id:first.id,base_revision:first.task.revision},message:'另查数量',queries:[extra]});
 state.insightPending={taskId:first.id,plan:ep,originalPlan:ep,tasks:[extra]};mergeConsultationPending(state,second);
 assert.equal(state.insightPending.plan.queries.length,3);
 const relationship=state.insightPending.plan.answer_goals.find(g=>g.kind==='relationship');assert.equal(relationship.query_ids.length,2);
 validateQueryPlan(state.insightPending.plan);
 first.task.consultation.pending=structuredClone(state.insightPending);const restored=restoreConsultation(state,first.id);
 assert.equal(restored.plan.answer_goals.find(g=>g.kind==='relationship').query_ids.length,2);validateQueryPlan(restored.plan);
});
