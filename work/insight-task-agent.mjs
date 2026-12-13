import {reviewConsultationGoals} from './consultation-goal-review.mjs';
import {answerGoalReadiness,goalGapBlocks} from './consultation-answer-goals.mjs';
import {answerFailureBlock} from './answer-number-guard.mjs';
import {interviewPostLimit,validateInterviewRequest} from './interview-request.mjs';
import {interviewQuestionFallback} from './interview-answer.mjs';
import {linkConsultationAction,relatedStatusText} from './consultation_task_context.mjs';
import {userTaskLedger,beginUserTask,finishUserTask,queryIdentity,queryOutcome,explanationOutcome,saveConsultation,restoreConsultation,mergeConsultationPending,reusableTaskEvidence,rememberTaskEvidence} from './assistant_user_tasks.mjs';
import {createNodeServiceGate} from './assistant_node_capabilities.mjs';
import {composeConsultationAnswer} from './consultation-answer.mjs';
import {metricTables,checkedTableBlocks} from './insight-markdown-tables.mjs';
import {applyContextUpdate} from './assistant_context.mjs';
import {randomUUID} from 'node:crypto';
import {validateQueryPlan,isInsightContinuation} from './insight-query-plan.mjs';
import {runInsightGraph} from './insight-query-graph.mjs';
import {trainingPool,evidenceBlocks,validateInsightResponse} from './insight-query-agent.mjs';
import {attachSalaryRangeCharts} from './insight-salary-series.mjs';
import {redactPersonalInfo,modelAvailability} from './job_decision_assistant.mjs';
import {assistantUsage} from './model_usage.mjs';
import {reviseConversation,conversationSnapshot} from './assistant_message_revision.mjs';
import {rolesInQuestion} from './job_assistant_roles.mjs';
import {traceOperation} from './assistant_observability.mjs';
import {catalogResponse,validateCatalogResponse,catalogAnswerContract} from './role-catalog-query.mjs';
import {selectConsultationRoles,applyRoleSelections} from './consultation-role-selector.mjs';
import {applyKeywordView,presentationEvidence} from './insight-keyword-presentation.mjs';
import {applyConfirmedScope} from './consultation-scope-choice.mjs';

const subplan=(plan,queries)=>({...plan,role:queries[0]?.role||plan.role,queries,followup:false,background:[]});
const actionState=(record,id)=>[...(record.state.actions||[]),...(record.state.workspace?.actions||[])].find(a=>a.id===id);
export function createTaskQueryAgent({repository,store,workspace,collection,database,preparation=null,interviewStore=null,getModel=async()=>({}),fetcher=fetch,selectRoles=selectConsultationRoles,reviewGoals=reviewConsultationGoals,graph=runInsightGraph,now=Date.now}){
  const services={store,workspace,collection,preparation,interviewStore};
  async function explain(plan,evidence,signal,requests,message,budget){
    const env=await getModel();
    if(!modelAvailability(env).configured)return plan.background.length?[{type:'text',incomplete:true,text:'目前只能展示查询数据，综合解释暂不可用。'}]:[];
    return composeConsultationAnswer({message:redactPersonalInfo(message),plan,evidence,env,fetcher,signal,requests,budget});
  }
  function blocksFor(e){
    if(e.metric!=='interviews')return evidenceBlocks([e]).filter(b=>b.type!=='metrics').map(b=>b.type==='text'?{...b,text:b.text.replace(/^### [^\n]+\n\n/,'')}:b);
    return interviewQuestionFallback([e]);
  }
  async function run(body,semantic,{signal,emit=()=>{},preparationEvent=null,preparationTask=null,budget,lockedRecord=null}={}){
    const capabilityTrace=[];
    const gate=createNodeServiceGate({
      orchestrator:[],validate_plan:[],confirm_scope:['preparation.decide'],select_roles:['store.roleOptions','roles.select','goals.review'],
      check_readiness:['store.readiness','preparation.lookup'],check_related_tasks:['collection.read','workspace.status'],
      query_metrics:['store.query','interviewStore.search'],query_catalog:['store.queryCatalog'],
      prepare_gap:['preparation.propose','workspace.status','workspace.prepare','collection.prepare','training.candidates'],
      compose_answer:['answer.compose'],validate_evidence:[],
    },{handoffs:{compose_answer:['prepare_gap'],prepare_gap:['compose_answer']},onHandoff:event=>{capabilityTrace.push(event);emit({type:'capability_handoff',...event});}});
    const {store,workspace,collection,preparation,interviewStore}=Object.fromEntries(Object.entries(services).map(([name,value])=>[name,gate.service(name,value)]));
    if(body.resume!=null||!repository)return null;
    const id=body.conversationId||randomUUID();
    const execute=async()=>{
      let record=lockedRecord||await repository.read(id);if(body.conversationId&&!record)throw Error('会话不存在');
      if(record)userTaskLedger(record.state);
      let foreground=null;
      if(preparationEvent){
        const prior=record?.turns.find(e=>e.turn.preparation_event_id===preparationEvent);if(prior)return prior.turn;
        if(record?.state.insightPending?.taskId!==preparationTask||record?.state.userTasks?.activeTaskId!==preparationTask){
          const saved=record?.state.userTasks?.tasks[preparationTask]?.consultation||record?.state.preparationConsultations?.[preparationTask];if(!saved)throw Error('原咨询已经变化，未执行自动续答');
          foreground=structuredClone(Object.fromEntries(['insightPending','insightPlan','consultationTask'].map(k=>[k,record.state[k]])));
          record.state.insightPending=structuredClone(saved.pending);record.state.consultationTask=structuredClone(saved.task);
        }
      }
      if(semantic?.snapshotUpdated!==undefined&&record?.updated!==semantic.snapshotUpdated)throw Error('会话已更新，请重新提问');
      if(body.editTurnId)record=reviseConversation(record,body,now);
      if(semantic?.scope_choice){
        if(!preparation||!record)throw Error('范围确认服务不可用');
        const chosen=await gate.run('confirm_scope',()=>preparation.decide({conversationId:id,...semantic.scope_choice},{lockedRecord:record}));
        record=await repository.read(id);
        semantic={...semantic,snapshotUpdated:record.updated,resume_consultation:true,consultation_task_id:chosen.parentTaskId};
      }
      const resumeId=preparationTask||semantic?.consultation_task_id||(semantic?.resume_consultation?record?.state.insightPending?.taskId:null);
      if(resumeId&&record?.state.userTasks?.tasks[resumeId]?.consultation?.pending)restoreConsultation(record.state,resumeId);
      const pending=record?.state.insightPending,resuming=!!pending&&semantic?.resume_consultation===true;
      let plan=resuming?pending.plan:semantic?.plan;
      if(!plan||['collection','clarify'].includes(semantic?.route))return null;
      const linked=semantic?.task_link?.task_id&&record?.state.userTasks?.tasks[semantic.task_link.task_id];
      plan=validateQueryPlan(plan,{previous:linked?.consultation?.plan||record?.state.insightPlan,dependencyQueries:resuming?(pending.originalPlan?.queries||[]):[]});
      record??={id,title:redactPersonalInfo(String(body.message)).slice(0,30),created:now(),updated:now(),state:{history:[],filters:{},recent:[],compared:[]},turns:[]};
      applyContextUpdate(record.state,semantic);
      let userRun,taskId,relatedActions=[],roleSelections=[];
      const initializeTask=()=>{
        if(userRun)return;
        userRun=beginUserTask(record.state,{link:semantic?.task_link,message:body.message,queries:plan.queries,background:plan.background,catalog:plan.kind==='catalog'?plan.catalog:null,resumeId:resuming?resumeId||pending.taskId:null,backgroundEvent:!!preparationEvent,now});
        taskId=userRun.id;relatedActions=[...(userRun.task.consultation?.task?.relatedActions||[])];
      };
      const requests=[...(semantic?.diagnostic?.additional_requests||[]),...(semantic?.diagnostic?.http_status?[semantic.diagnostic]:[])],states=new Map(),failures=new Map();
      const completed=resuming?pending.completed||[]:[],actions=[],gaps=[],pendingTasks=[],relatedStatuses=[],statusTrace=[];
      let backgroundBlocks=resuming?pending.backgroundBlocks:null;
      const preparationActions=new Map();
      async function select(p){
        if(!resuming&&p.queries.some(q=>['skills','tasks'].includes(q.metric))){
          p=await gate.invoke('goals.review',()=>reviewGoals({message:redactPersonalInfo(body.message),plan:p,getModel,fetcher,signal,requests,budget}));
          plan=p;
        }
        if(p.queries.some(q=>q.metric!=='interviews')){
          try{
            const options=await store.roleOptions();
            roleSelections=await gate.invoke('roles.select',()=>selectRoles({plan:p,options,getModel,fetcher,signal,requests,budget}));
            const scopeTask=resumeId||semantic?.task_link?.task_id;
            if(scopeTask)roleSelections=applyConfirmedScope(roleSelections,{state:record.state,taskId:scopeTask,plan:p,options});
            plan=applyRoleSelections(p,roleSelections);
          }catch(error){
            signal?.throwIfAborted();
            roleSelections=[...new Set(p.queries.filter(q=>q.metric!=='interviews').map(q=>q.requested_role||q.role))].map(target=>({target,status:'failed',role_id:null,reason:'分类器关联未完成：'+String(error.message).slice(0,180)}));
            plan=applyRoleSelections(p,roleSelections);
          }
          statusTrace.push({tool:'select_consultation_roles',origin:'consultation',status:roleSelections.some(s=>['failed','uncertain'].includes(s.status))?'failed':'ready',result:{selections:roleSelections},checkedAt:now()});
        }
        initializeTask();return plan;
      }
      async function prepareCards(){
        if(!preparation)return;
        for(const q of plan.queries){
          const readiness=states.get(q.id);if(!readiness||['ready','failed'].includes(readiness.status)||preparationActions.has(q.role))continue;
          const existing=(record.state.actions||[]).find(a=>a.operation==='consultation_preparation'&&a.parentTaskId===taskId&&a.role===q.role&&!['completed','cancelled','superseded'].includes(a.status));
          if(existing&&(preparationEvent||semantic?.scope_choice)){preparationActions.set(q.role,existing);continue;}
          if(preparationEvent)continue;
          const action=await preparation.propose({conversationId:id,taskId,role:q.role,queries:plan.queries.filter(t=>t.role===q.role),readiness});
          if(action.pool)statusTrace.push({tool:action.pool.requiresSemanticRecall?'collection_source_history':'collection_suspected_candidates',parameters:{role:q.role},origin:'consultation',status:action.pool.status==='probe_failed'?'failed':'ready',result:action.pool,checkedAt:action.updatedAt});
          preparationActions.set(q.role,action);
          record.state.actions=[...(record.state.actions||[]).filter(a=>a.id!==action.id),action];
          if(!relatedActions.some(a=>a.actionId===action.id))relatedActions.push({actionId:action.id,role:q.role,kind:'preparation'});
          emit({type:'preparation_card',action});
        }
      }
      async function check(p){
        // Custom graph adapters must not bypass classifier selection either.
        if(!userRun){p=await gate.run('select_roles',()=>select(p));}
        const cached=new Map(),knownPreparation=new Map();
        for(const q of p.queries){
          if(q.metric==='interviews'){states.set(q.id,{status:interviewStore?'ready':'failed',error:interviewStore?null:'面经库未连接'});continue;}
          const selection=roleSelections.find(s=>s.target===(q.requested_role||q.role));
          if(selection?.status==='needs_confirmation'){states.set(q.id,{status:'scope_confirmation',selection});continue;}
          if(['failed','uncertain'].includes(selection?.status)){
            const target=q.requested_role||q.role;
            if(preparation?.lookup&&!knownPreparation.has(target)){
              try{
                const found=await traceOperation('lookup_existing_preparation',{role:target,taskId},()=>preparation.lookup(target),{runType:'tool'});
                knownPreparation.set(target,found);
                statusTrace.push({tool:'lookup_existing_preparation',origin:'consultation',status:'ready',parameters:{role:target},result:{recoverable:found.recoverable,training:found.training,preparation:found.preparation},checkedAt:now()});
              }catch(error){signal?.throwIfAborted();knownPreparation.set(target,null);statusTrace.push({tool:'lookup_existing_preparation',origin:'consultation',status:'failed',parameters:{role:target},message:String(error.message).slice(0,180),checkedAt:now()});}
            }
            states.set(q.id,knownPreparation.get(target)?.recoverable?{status:'preparation_existing',selection}:{status:'failed',error:selection.reason,code:'classifier_selection_'+selection.status});continue;
          }
          if(selection?.status==='unmatched'){states.set(q.id,{status:'classifier_missing',selection});continue;}
          if(!cached.has(q.role))try{cached.set(q.role,await traceOperation('query_role_readiness',{role:q.role,taskId},()=>store.readiness(subplan(p,[q]),{schedule:false}),{runType:'tool'}));}catch(e){cached.set(q.role,{status:'failed',error:String(e.message).slice(0,250)});}
          states.set(q.id,cached.get(q.role));
          if(!statusTrace.some(t=>t.tool==='query_role_readiness'&&t.parameters.role===q.role))statusTrace.push({tool:'query_role_readiness',parameters:{role:q.role},origin:'consultation',status:cached.get(q.role)?.status==='failed'?'failed':'ready',result:cached.get(q.role),checkedAt:now()});
        }
        return {status:!p.queries.length||[...states.values()].some(s=>s.status==='ready')?'ready':'blocked',check_related:resuming&&[...states.values()].some(s=>s.status!=='ready')};
      }
      async function query(p){
        const evidence=[],queried=new Map();
        for(const q of p.queries){
          if(states.get(q.id)?.status!=='ready')continue;
          signal?.throwIfAborted();
          try{
            let e;
            if(q.metric==='interviews'){
              const request=q.interview?validateInterviewRequest(q.interview):null;
              const searches=request?.mode==='compare'?request.roles.map(role=>({...request,mode:request.topic?'role_topic':'role_overview',roles:[role]})):[request];
              const results=[];
              for(const target of searches){
                const result=await interviewStore.search({query:target?.topic||(request?.mode==='compare'?target.roles[0]:q.question),filters:{roles:target?.roles||rolesInQuestion(q.role)},limit:target?interviewPostLimit(request):6,strictRole:true,signal,interviewRequest:target});
                const usage=result.retrieval?.usage;if(usage?.requests)requests.push({provider:'qwen',model:usage.model,prompt_tokens:usage.input,completion_tokens:0});
                results.push({role:target?.roles[0]||q.role,result});
              }
              const interview=results.length===1?results[0].result:{status:'ready',mode:'interviews',groups:results,sources:results.flatMap(({role,result})=>result.sources.map(s=>({...s,queried_roles:[role]}))),scope:{interview_request:request},message:'已分别查询比较对象；未检索到共同题目不代表完全没有交集。'};
              e={...q,interview_request:request,interview,statistics:{count:interview.sources?.length||0},items:[],provenance:{revision:interview.retrieval?.version||'interview',prepared_at:new Date(now()).toISOString()}};
            }else{
              const publication=states.get(q.id).publication;
              const executionKey=JSON.stringify([queryIdentity({...q,requested_role:q.role}),publication?.id,publication?.version,publication?.rules_hash,publication?.revision]);
              const same=queried.get(executionKey);
              const reused=same?null:reusableTaskEvidence(record.state,q,publication);
              if(same){e={...structuredClone(same),id:q.id,question:q.question,requested_role:q.requested_role||q.role};statusTrace.push({tool:'reuse_snapshot_query',origin:'consultation',status:'ready',parameters:{role:q.role,metric:q.metric},result:{source_query_id:same.id,generation:publication?.id}});}
              else if(reused){e=reused;statusTrace.push({tool:'reuse_verified_evidence',origin:'consultation',status:'ready',parameters:{role:q.role,metric:q.metric},result:e.reused_from});}
              else{const result=await traceOperation(q.keyword_search?'search_field_keywords':'query_'+q.metric,{plan:subplan(p,[q]),publication:states.get(q.id).publication},()=>store.query(subplan(p,[q]),states.get(q.id).publication),{runType:'tool'});e=result.find(e=>e.id===q.id);}
              if(!e||e.role!==q.role||e.metric!==q.metric||JSON.stringify(e.filters)!==JSON.stringify(q.filters)||JSON.stringify(e.exclude_filters||{})!==JSON.stringify(q.exclude_filters||{}))throw Error('查询结果与子任务岗位或条件不一致，未采用');
              if(q.metric==='salary')e.salary_axis=q.salary_axis||'roles';
              e=applyKeywordView(e,q);
              queried.set(executionKey,e);
            }
            if(preparation&&!preparationEvent&&e.metric!=='interviews'&&(!e.statistics.count||['skills','tasks'].includes(e.metric)&&!(e.statistics.keyword_document_count??e.items?.length))){
              states.set(q.id,{status:!e.statistics.count?'data_missing':'semantic_missing'});continue;
            }
            evidence.push(e);
          }catch(error){if(signal?.aborted)throw signal.reason;failures.set(q.id,String(error.message).slice(0,250));}
        }
        return evidence;
      }
      async function checkRelated(){
        const checked=new Set();
        for(const t of pending?.tasks||[]){
          if(states.get(t.id)?.status==='ready')continue;
          const refs=relatedActions.filter(a=>a.role===t.role);
          if(t.actionId&&!refs.some(a=>a.actionId===t.actionId))refs.push({actionId:t.actionId,kind:t.phase,role:t.role});
          for(const ref of refs){
            if(checked.has(ref.actionId))continue;checked.add(ref.actionId);
            if(ref.kind==='preparation')continue;
            const a=actionState(record,ref.actionId),kind=ref.kind==='training'||a?.operation==='training'?'training':'collection';
            const status={role:t.role,kind,actionId:ref.actionId,checkedAt:now()};
            const step={tool:kind==='training'?'training_task_status':'collection_task_status',parameters:{action_id:ref.actionId},origin:'consultation',status:'ready'};
            try{
              if(!a)throw Error('关联确认卡不可读取');
              const expires=a.expiresAt??a.expires_at;
              const task=a.receipt?.task?.id||a.task?.id;
              const job=a.jobId||a.receipt?.jobId||a.receipt?.job?.id;
              if(a.status==='pending'){status.status=expires&&expires<=now()?'expired':'pending_confirmation';step.tool='read_confirmation_status';}
              else if(a.status==='cancelled'){status.status='cancelled';step.tool='read_confirmation_status';}
              else if(kind==='collection'){
                if(!task)throw Error('关联采集任务ID缺失');step.parameters.task_id=task;
                const result=await traceOperation(step.tool,step.parameters,()=>collection.read('collection_task_status',{task_id:task},structuredClone(record.state)),{runType:'tool'});
                if(!result.task||result.task.id!==task)throw Error('采集状态与关联任务ID不一致');
                Object.assign(status,{taskId:task,status:result.task.status,rows:result.task.stored_rows,progress:result.task.progress});
              }else{
                if(!job)throw Error('关联训练任务ID缺失');step.parameters.job_id=job;
                const live=await traceOperation(step.tool,step.parameters,()=>workspace.status(id),{runType:'tool'});
                const item=live.artifacts?.find(x=>x.kind==='training'&&x.jobId===job);
                if(!item)throw Error('关联训练任务不可读取');
                Object.assign(status,{jobId:job,status:item.status,progress:item.run?.progress,message:item.message});
              }
            }catch(error){status.error=String(error.message).slice(0,180);status.status='unavailable';step.status='failed';}
            relatedStatuses.push(status);statusTrace.push({...step,checkedAt:status.checkedAt,result:status});
          }
        }
        return {items:relatedStatuses};
      }
      async function prepareGaps(){
        await prepareCards();
        const roleActions=new Map();
        for(const q of plan.queries){
          const s=states.get(q.id)||{};if(s.status==='ready'&&!failures.has(q.id))continue;
          const error=failures.get(q.id)||s.error;
          const status=failures.has(q.id)||s.status==='failed'?'failed':'blocked';
          const oldTask=resuming?pending.tasks?.find(t=>t.id===q.id):null;
          pendingTasks.push({...q,status,reason:error||s.status,...(oldTask?.actionId?{actionId:oldTask.actionId,phase:oldTask.phase}:{})});
          if(status==='failed'){gaps.push({title:q.question,message:`本项暂未完成：${error||'查询失败'}。其他可用结果已保留。`});continue;}
          if(preparation){
            const a=preparationActions.get(q.role);if(a&&!roleActions.has(q.role)){actions.push(a);roleActions.set(q.role,a);gaps.push({title:q.role,message:a.message});}continue;
          }
          if(['preparing','preparation_failed'].includes(s.status)){gaps.push({title:q.question,message:s.status==='preparation_failed'?`“${q.role}”分类器已可用，但查询数据准备失败：${s.error||'请查看会话任务'}。原问题已保留。`:`“${q.role}”分类器已可用，${s.preparation?.status==='classifying'?'正在对岗位分类':'正在准备查询数据'}${s.preparation?.progress?.total?`（${s.preparation.progress.done||0}/${s.preparation.progress.total}）`:''}，发布后可继续原问题。`});continue;}
          if(roleActions.has(q.role))continue;
          if(resuming){
            const linked=relatedStatuses.filter(s=>s.role===q.role);
            gaps.push({title:q.role,message:linked.length?linked.map(relatedStatusText).join('\n'):`“${q.role}”暂未发布可查询数据，且未找到可核对的关联任务。本轮没有启动采集或训练。`});
            const old=pending.tasks?.find(t=>t.role===q.role&&t.actionId),a=old&&actionState(record,old.actionId);
            if(a?.status==='pending'&&(!(a.expiresAt??a.expires_at)||(a.expiresAt??a.expires_at)>now()))actions.push({...a});
            roleActions.set(q.role,a||null);continue;
          }
          const old=pending?.tasks?.find(t=>t.role===q.role&&t.actionId),previous=old&&actionState(record,old.actionId);
          if(resuming&&previous?.status==='cancelled'){gaps.push({title:q.question,message:'该补充操作已取消，本项保持未完成。'});roleActions.set(q.role,null);continue;}
          let action;
          const training=(await workspace.status?.(id).catch(()=>null))?.artifacts?.find(a=>a.kind==='training'&&a.role===q.role);
          if(training?.status==='needs_validation'){gaps.push({title:`${q.role} · 技能职责召回待验证`,message:training.message||'综合阈值尚未验证，不能判定缺数据或自动补采',options:[]});roleActions.set(q.role,null);continue;}
          const trainingFailed=training&&['needs_samples','rejected'].includes(training.status);
          if(previous&&!trainingFailed&&['pending','submitted','executing'].includes(previous.status)&&(!previous.expiresAt||previous.expiresAt>now()))action={...previous};
          else{
            const pool=gate.invoke('training.candidates',()=>trainingPool(database,q.role));
            if(trainingFailed){pool.sufficient=false;pool.canPrepare=false;}
            const canPrepare=pool.sufficient||pool.canPrepare;
            const result=canPrepare?await workspace.prepare({operation:'training',role:q.role},record.state,{message:`准备${q.role}技能职责召回与分类器训练`}):await collection.prepare({action:'create_start',label:q.role,keywords:[q.role],city_scope:'all',platform_scope:'all'},record.state,`创建并启动${q.role}采集任务，覆盖全国所有已支持城市和全部可用平台`,{preservePending:true});
            action=result.action;if(action&&canPrepare)action.operation??='training';gaps.push({title:`${q.role} · 缺少合格分类器`,message:`可用去重正文 ${pool.usable} 条。${canPrepare?'可确认准备技能职责向量召回；疑似正例至少143条才标注，标注正例至少125条才训练。':'建议确认补采后再检查训练条件。'}`,options:[]});
          }
          action=linkConsultationAction(record.state,action,{taskId,role:q.role});
          if(action&&!relatedActions.some(a=>a.actionId===action.id))relatedActions.push({actionId:action.id,role:q.role,kind:action.operation==='training'?'training':'collection'});
          roleActions.set(q.role,action);if(action)actions.push(action);
        }
        for(const t of pendingTasks){const a=roleActions.get(t.role);if(a){t.actionId=a.id;t.phase=a.operation==='consultation_preparation'?'preparation':a.operation==='training'?'training':'collection';}}
      }
      async function compose(evidence){
        if(plan.kind==='catalog'){
          const env=await getModel();
          if(!modelAvailability(env).configured)return catalogResponse(plan,evidence);
          try{
            const answer=await gate.invoke('answer.compose',()=>composeConsultationAnswer({message:redactPersonalInfo(body.message),plan,evidence,env,fetcher,signal,requests,budget,answerContract:catalogAnswerContract(evidence[0])}));
            return catalogResponse(plan,evidence,answer);
          }catch(error){
            signal?.throwIfAborted();const fallback=catalogResponse(plan,evidence);fallback.result.answer_style='verified-catalog-fallback';fallback.result.composition_error=String(error.message).slice(0,160);return fallback;
          }
        }
        const answerPlan=resuming?{...(pending.originalPlan||plan),queries:[...new Map([...(pending.originalPlan?.queries||[]),...plan.queries].map(q=>[q.id,q])).values()]}:plan;
        const all=presentationEvidence([...completed,...evidence],answerPlan),goalState=answerGoalReadiness(answerPlan,all),visible=goalState.evidence;await gate.handoff('prepare_gap','查询结果存在的缺口由数据准备节点核对，保留原咨询范围',prepareGaps);
        if(resuming&&evidence.length)backgroundBlocks=null;
        const statusOnly=resuming&&!evidence.length&&pendingTasks.length>0;
        if(!statusOnly&&(!preparation||all.length||!pendingTasks.length)&&(!backgroundBlocks||backgroundBlocks.some(b=>b.incomplete)))try{backgroundBlocks=await gate.handoff('compose_answer','基于已核验的查询证据组织回答',()=>gate.invoke('answer.compose',()=>explain(answerPlan,all,signal,requests,resuming?pending.message:body.message,budget)));}catch(error){backgroundBlocks=[answerFailureBlock(error,all)];}
        backgroundBlocks??=[];
        const composed=backgroundBlocks.length>0&&backgroundBlocks.every(b=>b.answer_composed);
        let blocks;
        if(composed)blocks=backgroundBlocks.flatMap(b=>b.type==='selected_chart'?evidenceBlocks([all.find(e=>e.id===b.ref)]).filter(x=>x.type==='chart'):[b]);
        else{
          const tables=metricTables(visible),grouped=new Set(tables.flatMap(t=>t.refs));
          blocks=[...checkedTableBlocks(tables),...visible.filter(e=>!grouped.has(e.id)).flatMap(blocksFor),...backgroundBlocks,...goalGapBlocks(answerPlan,goalState)];
        }
        blocks=attachSalaryRangeCharts(blocks,visible);
        const consented=roleSelections.filter(s=>s.scopeConsent&&all.some(e=>(e.requested_role||e.role)===s.target));
        if(consented.length)blocks.unshift({type:'text',text:consented.map(s=>`按你确认的「${s.role}」分类范围分析「${s.target}」；以下统计不代表原目标的全部岗位。`).join('\n')});
        if(statusOnly)blocks=[];
        if(preparation&&pendingTasks.length)blocks.push({type:'text',incomplete:true,text:[...preparationActions.values()].map(a=>a.message).join('\n')||'原问题已保留，正在核对当前数据和关联任务。'});
        const pendingRoles=new Set();
        for(const q of pendingTasks){if(preparation&&q.status!=='failed'||pendingRoles.has(q.role))continue;pendingRoles.add(q.role);blocks.push({type:'text',incomplete:true,text:resuming?(q.status==='failed'||['preparing','preparation_failed'].includes(states.get(q.id)?.status)?gaps.find(g=>g.title===q.question)?.message:relatedStatuses.filter(s=>s.role===q.role).map(relatedStatusText).join('\n')||gaps.find(g=>g.title===q.question||g.title===q.role)?.message||`“${q.role}”尚未发布可查询数据，本轮未启动新任务。`):`${q.role}的数据暂未齐备：${q.status==='failed'?`查询暂未成功（${q.reason}）`:'需先准备对应数据或分类器'}。已有结果可以先作参考。`});}
        const insufficient=all.filter(e=>queryOutcome(e,e).status!=='completed'||preparationEvent&&e.metric!=='interviews'&&!e.statistics.count);
        const insufficientIds=new Set(insufficient.map(e=>e.id));
        const coverage=[...all.map(e=>({id:e.id,role:e.role,question:e.question,status:goalState.blockedIds.has(e.id)||insufficientIds.has(e.id)||e.metric==='interviews'&&backgroundBlocks.some(b=>b.incomplete&&(!b.refs||b.refs.includes(e.id)))?'partial':'answered',...(insufficientIds.has(e.id)?{reason:'evidence_insufficient'}:e.metric==='interviews'&&backgroundBlocks.some(b=>b.incomplete&&(!b.refs||b.refs.includes(e.id)))?{reason:backgroundBlocks.find(b=>b.incomplete&&(!b.refs||b.refs.includes(e.id)))?.incomplete_reason||'composition_incomplete'}:{})})),...pendingTasks.map(({id,role,question,status,reason})=>({id,role,question,status,reason})),...plan.background.map((question,i)=>({id:'b'+(i+1),question,status:backgroundBlocks.some(b=>b.incomplete&&(!b.refs||b.background_incomplete))?'failed':'answered'}))];
        for(const q of plan.queries.filter(q=>insufficientIds.has(q.id)))if(!pendingTasks.some(t=>t.id===q.id))pendingTasks.push({...q,status:'blocked',reason:'evidence_insufficient',phase:'preparation',actionId:relatedActions.find(a=>a.role===q.role)?.actionId});
        if(pendingTasks.length)record.state.insightPending={taskId,plan:{...plan,queries:pendingTasks.map(({status,reason,actionId,phase,...q})=>q)},originalPlan:resuming?pending.originalPlan||plan:plan,completed:all,backgroundBlocks,tasks:pendingTasks,message:resuming?pending.message:redactPersonalInfo(body.message),at:now(),phase:pendingTasks[0].phase,actionId:pendingTasks[0].actionId};
        else if(insufficient.length){
          const remaining=plan.queries.filter(q=>insufficientIds.has(q.id));
          record.state.insightPending={taskId,plan:{...plan,queries:remaining},originalPlan:pending.originalPlan||plan,completed:all.filter(e=>!insufficientIds.has(e.id)),backgroundBlocks,tasks:remaining.map(q=>({...q,status:'blocked',reason:'evidence_insufficient',phase:'preparation',actionId:relatedActions.find(a=>a.role===q.role)?.actionId})),message:pending.message,at:now()};
        }
        else if(backgroundBlocks.some(b=>b.incomplete))record.state.insightPending={taskId,plan:{...plan,queries:[]},completed:all,backgroundBlocks,tasks:[],message:redactPersonalInfo(body.message),at:now()};
        else delete record.state.insightPending;
        record.state.consultationTask={id:taskId,role:plan.role,plan:resuming?pending.originalPlan||plan:plan,status:pendingTasks.length?'waiting_for_data':insufficient.length||backgroundBlocks.some(b=>b.incomplete)?'partial':'answered',relatedActions,sourceQuestion:resuming?pending.message:redactPersonalInfo(body.message),updatedAt:now()};
        const mode=all.length?'inline_insight':actions[0]?.operation?'workspace':actions[0]?'collection':pendingTasks.length?'workspace':'inline_insight';
        return {blocks,evidence:all,result:{consultation_task_id:taskId,related_statuses:relatedStatuses,status:pendingTasks.length||insufficient.length||backgroundBlocks.some(b=>b.incomplete)?'partial':'ready',mode,answer_style:composed?'consultation-concise-v1':'verified-data-fallback',plan,coverage,gaps,action:actions[0],additionalActions:actions.slice(1),sources:[...new Map(all.flatMap(e=>e.interview?.sources||[]).map(s=>[s.citation,s])).values()]}};
      }
      const nodeTrace=[];
      const handlers={validate_plan:p=>{plan=validateQueryPlan(p,{dependencyQueries:resuming?(pending.originalPlan?.queries||[]):[]});if(plan.kind==='catalog')initializeTask();return plan;},select_roles:select,check_readiness:check,check_related_tasks:checkRelated,query_metrics:query,query_catalog:async p=>[await traceOperation('query_role_catalog',p.catalog,()=>store.queryCatalog(p.catalog),{runType:'tool'})],prepare_gap:()=>compose([]),compose_answer:s=>compose(s.evidence),validate_evidence:r=>{
        if(plan.kind==='catalog')return validateCatalogResponse(r,plan);
        const expected=new Set([...completed,...plan.queries].map(q=>q.id));
        for(const item of r.result.coverage)expected.delete(item.id);
        if(expected.size)throw Error('回答遗漏子任务');return validateInsightResponse(r);
      }};
      const response=await graph(plan,Object.fromEntries(Object.entries(handlers).map(([name,handler])=>[name,async payload=>{const step={node:name,status:'running'};nodeTrace.push(step);try{const value=await gate.run(name,()=>handler(payload));step.status='completed';return value;}catch(error){step.status='failed';throw error;}}])),{signal,emit});
      signal?.throwIfAborted();
      const answer=response.blocks.filter(b=>b.type==='text').map(b=>b.text).join('\n\n'),turn={turnId:randomUUID(),conversationId:id,assistant_flow_version:12,context_domain:'consultation',execution:'langgraph',answer,blocks:response.blocks,result:{...response.result,message:answer,evidence:response.evidence},trace:response.result.coverage.filter(c=>c.id.startsWith('q')).map(c=>({tool:plan.queries.find(q=>q.id===c.id)?.metric||'query',origin:'consultation',rows:response.evidence.find(e=>e.id===c.id)?.statistics.count||0,status:c.status==='answered'?'ready':'failed',message:c.reason})),filters:{roles:[...new Set(plan.queries.map(q=>q.role))]},intent_recognition:semantic?.diagnostic,usage:assistantUsage({requests})};
      turn.result.node_trace=nodeTrace;turn.result.role_selections=roleSelections;turn.capability_execution={handoffs:capabilityTrace};turn.trace=[...statusTrace,...turn.trace];
      if(preparationEvent){turn.preparation_event_id=preparationEvent;turn.automatic=true;if(foreground)turn.background_completion=true;}
      if(plan.kind==='catalog'){
        turn.trace=[{tool:'query_role_catalog',parameters:plan.catalog,origin:'consultation',rows:response.evidence[0].total,status:response.result.status==='ready'?'ready':'partial'}];turn.result.node_trace=nodeTrace;
        record.state.catalogQuery=plan.catalog;
      }else record.state.insightPlan=resuming?pending.originalPlan||plan:plan;
      const outcomes=plan.queries.map(q=>queryOutcome(q,response.evidence.find(e=>queryIdentity(e)===queryIdentity(q)),response.result.coverage.find(c=>c.id===q.id)?.status));
      if(plan.kind==='catalog')for(const n of userRun.task.needs.filter(n=>userRun.needIds.includes(n.id)&&n.kind==='catalog'))outcomes.push({key:n.key,status:response.result.status==='ready'?'completed':'pending'});
      for(const question of plan.background)outcomes.push(explanationOutcome(question,!backgroundBlocks?.some(b=>b.incomplete&&(!b.refs||b.background_incomplete))&&!!backgroundBlocks?.length));
      finishUserTask(record.state,userRun,outcomes,turn,{now});
      rememberTaskEvidence(record.state,userRun,response.evidence,turn.turnId);
      mergeConsultationPending(record.state,userRun);saveConsultation(record.state,userRun);
      if(preparation){
        record.state.preparationConsultations??={};
        if(record.state.insightPending?.taskId===taskId&&relatedActions.some(a=>a.kind==='preparation'))record.state.preparationConsultations[taskId]={pending:structuredClone(record.state.insightPending),task:structuredClone(record.state.consultationTask)};
        else if(preparationEvent)delete record.state.preparationConsultations[taskId];
      }
      if(foreground)for(const [key,value]of Object.entries(foreground)){if(value===undefined)delete record.state[key];else record.state[key]=value;}
      record.state.history=[...(record.state.history||[]),...(preparationEvent?[]:[{role:'user',text:redactPersonalInfo(body.message).slice(0,1500)}]),{role:'assistant',text:answer.slice(0,2400)}].slice(-12);record.updated=now();
      record.turns.push({message:preparationEvent?'':redactPersonalInfo(body.message),...(preparationEvent?{automatic:true}:{}),turn,context:conversationSnapshot(record.state),at:now()});record.turns=record.turns.slice(-80);await repository.write(record);turn.session=repository.metadata(record);return turn;
    };
    return lockedRecord?execute():repository.withLock(id,execute);
  }
  async function continuation(id){
    const preparationStatus=preparation?await preparation.status(id):{};
    if(preparationStatus.managed)return {...preparationStatus,pending:preparationStatus.preparations.some(w=>!['completed','cancelled','superseded'].includes(w.status)),ready:false};
    const record=await repository.read(id),pending=record?.state.insightPending;if(!pending)return {...preparationStatus,pending:false};
    const tasks=pending.tasks||pending.plan.queries.map(q=>({...q,actionId:pending.actionId,phase:pending.phase}));let ready=false;
    for(const t of tasks){const a=actionState(record,t.actionId);
      const s=await store.readiness(subplan(pending.plan,[t]),{schedule:false});if(s.status==='ready'){ready=true;break;}
      if(t.phase==='collection'&&a?.receipt?.task?.id&&['submitted','completed','partial'].includes(a.status)){const r=await collection.read('collection_task_status',{task_id:a.receipt.task.id},structuredClone(record.state));ready||=['completed','partial'].includes(r.task?.status);}
      if(t.phase==='training'&&a?.status==='submitted'){const item=(await workspace.status(id)).artifacts?.find(i=>i.kind==='training'&&i.jobId===a.jobId);ready||=['needs_samples','needs_validation','rejected'].includes(item?.status);}
    }
    return {...preparationStatus,pending:true,ready,role:pending.plan.role};
  }
  if(preparation)preparation.setDelivery(async(w,{eventId,budget,signal})=>{
    const record=await repository.read(w.conversationId),pending=record?.state.userTasks?.tasks[w.taskId]?.consultation?.pending||(record?.state.insightPending?.taskId===w.taskId?record.state.insightPending:record?.state.preparationConsultations?.[w.taskId]?.pending);
    if(pending?.taskId!==w.taskId)throw Error('原咨询不在当前分支');
    return run({conversationId:w.conversationId,message:pending.message},{route:'career',action:'none',plan:pending.plan,resume_consultation:true},{preparationEvent:eventId,preparationTask:w.taskId,budget,signal});
  });
  return {run,continuation};
}
