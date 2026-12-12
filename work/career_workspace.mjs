import {applyContextUpdate} from './assistant_context.mjs';
import {publicProfileAction} from './profile_confirmation.mjs';
import {randomUUID} from 'node:crypto';
import {assistantUsage} from './model_usage.mjs';
import {requirementCoverage,coverageRankedJobs} from './resume_requirement_coverage.mjs';
import {redactPersonalInfo} from './job_decision_assistant.mjs';
import {resumeMessage} from './job_assistant_resume.mjs';
import {rolesInQuestion} from './job_assistant_roles.mjs';
import {profileEvidenceText} from './resume_matching_memory.mjs';
import {reviseConversation,conversationSnapshot} from './assistant_message_revision.mjs';
import {trainingNameContract,validateTrainingRole,validateTrainingIntent} from './training-intent.mjs';
import {queryConversationUsage} from './assistant_usage_query.mjs';
import {validateProfilePlan} from './profile_edit_contract.mjs';
import {profileMatchingText} from './resume_matching_memory.mjs';
import {diagnoseMatchingResults,normalizeMatchingFilters,matchingFilteredJobs,matchingDiagnosisPrompt,matchingDiagnosisEvidence,fallbackMatchingDiagnosis,validateMatchingDiagnosis} from './matching_diagnosis.mjs';
import {traceOperation} from './assistant_observability.mjs';
import {explainProfileDiagnosis} from './profile_matching_diagnosis.mjs';

const labels={analysis:'岗位洞察',training:'训练分类器',matching:'简历匹配',profile:'人才画像',quality:'数据质量',status:'会话任务',assessment:'核验岗位匹配度',resume_matching:'继续匹配',cancel_matching:'停止匹配',resume_training:'继续训练',cancel_training:'停止训练',classifiers:'分类器',delete_classifier:'删除分类器',discovery:'发现岗位方向',sources:'源数据明细'};
const finished=new Set(['completed','failed','data_failed','cancelled','interrupted','rejected','paused','partial','ready','empty','unavailable','needs_samples','needs_validation','awaiting_confirmation']);
export const workspaceTool={type:'function',function:{name:'career_workspace',description:'求职工作台：生成岗位洞察、训练分类器、查看质量或人才画像、重新匹配简历、查看长任务。分析复用同版本快照；训练和简历外发仅准备确认卡片，不直接启动。与只读问答不同，用户想生成报告或更新画像时使用。',parameters:{type:'object',properties:{operation:{type:'string',enum:Object.keys(labels)},role:{type:'string',maxLength:80}},required:['operation'],additionalProperties:false}}};

// Only unambiguous commands bypass the model. Free-form requests can use the
// same adapter through the agent tool. Questions about a feature stay in chat.
export function workspaceIntent(message,{hasResume=false,hasMatching=false}={}){
  const text=String(message||'').trim();
  if(hasResume||resumeMessage(text)!==null)return 'matching';
  if(/为什么|怎么样|如何实现|是什么|什么意思|有必要|能否|可不可以|是不是/.test(text))return null;
  if(/^(?:发现|探索|聚类|查看发现的).{0,8}岗位(?:方向)?/.test(text))return 'discovery';
  if(/^(?:查看|打开|显示)(?:原始|清洗后|采集|岗位)?(?:源数据|数据明细)/.test(text))return 'sources';
  if(/^(?:查看|打开|管理|显示)(?:可用|已有|岗位)?分类器/.test(text))return 'classifiers';
  if(/^(?:删除|移除).{1,50}分类器/.test(text))return 'delete_classifier';
  if(/^(?:核验|评估)(?:本页|前10条|前十条)?(?:岗位)?匹配(?:度|分)/.test(text))return 'assessment';
  if(/^(?:继续|恢复|续跑)(?:简历)?匹配/.test(text))return 'resume_matching';
  if(/^(?:停止|取消)(?:简历)?匹配/.test(text))return 'cancel_matching';
  if(/^(?:继续|恢复|续跑).{0,50}(?:分类器)?训练/.test(text))return 'resume_training';
  if(/^(?:停止|取消).{0,50}(?:分类器)?训练/.test(text))return 'cancel_training';
  if(/^(?:查看|打开|显示|检查|生成|刷新|帮我看下).{0,8}(?:数据质量|质量报告)/.test(text))return 'quality';
  if(/^(?:查看|打开|显示|刷新).{0,6}(?:人才画像|我的画像)/.test(text))return 'profile';
  if(hasMatching&&/^(?:补充|更新|调整|修改|删除|移除|新增|加上|记住|我还会|我还掌握|我做过|我用过).{0,200}/s.test(text))return 'matching';
  if(/^(?:查看|打开|显示|刷新)(?:本会话|当前会话|我的)?(?:任务|进度|结果)$/.test(text))return 'status';
  if(/(?:训练|新增|创建).{0,50}分类器|^训练.{1,50}(?:岗位|方向)$/.test(text))return 'training';
  if(/(?:生成|运行|开始|重新|更新|帮我做|帮我分析).{0,70}(?:岗位洞察|岗位分析|分析报告)|^(?:分析|洞察).{1,50}(?:岗位|方向)$/.test(text))return 'analysis';
  if(/^(?:重新匹配|更新匹配|匹配).{0,60}(?:岗位|方向)$/.test(text))return 'matching';
  return null;
}

export function createCareerWorkspace({repository,catalog,quality,matching,training,rows,startAnalysis,analysisSelection,analysisReport,removeClassifier=null,collectionControl=null,queryReadiness=null,trainingReadiness=null,diagnosisModelFactory=null,now=Date.now}){
  const workspace=state=>{const w=state.workspace??={version:1};w.actions??=[];w.artifacts??=[];return w;};
  const briefAction=a=>a.operation==='profile_update'?publicProfileAction(a):({id:a.id,...(a.parentTaskId?{parentTaskId:a.parentTaskId}:{}),...(['training','resume_training','cancel_training'].includes(a.operation)?{jobId:a.jobId||a.payload?.id||a.receipt?.id}:{}),operation:a.operation,role:a.role,title:labels[a.operation],status:a.status,retryable:a.retryable===true,createdAt:a.createdAt,expiresAt:a.expiresAt,message:a.message,receipt:a.receipt});
  const unstartedJob=(a,jobs)=>a.operation==='training'&&a.jobId&&jobs.find(j=>j.id===a.jobId&&j.status==='queued'&&!j.runId&&!j.confirmedAt);
  async function resolveRole(text,state,requested){
    const available=(await catalog()).roles.filter(r=>r.status==='ready').map(r=>r.role);
    const canonical=value=>{const candidates=rolesInQuestion(value);return available.includes(value)?value:available.find(r=>rolesInQuestion(r).some(x=>candidates.includes(x)))||value;};
    if(requested){if(typeof requested!=='string'||!requested.trim()||requested.length>80)throw Error('岗位名称需为1–80字');return {role:canonical(requested.trim()),available};}
    const mentioned=available.filter(r=>text.includes(r)).sort((a,b)=>b.length-a.length);
    const explicit=text.match(/(?:删除|移除)(?:一个)?\s*[“「"']?(.{1,50}?)[”」"']?\s*(?:岗位)?分类器/);
    const command=text.match(/^(?:生成|更新|分析|洞察|匹配)(.{1,50}?)(?:岗位洞察|岗位分析|分析报告|岗位|方向)$/);
    const aliases=rolesInQuestion(text),known=aliases.length===1?available.find(r=>rolesInQuestion(r).includes(aliases[0])):null;
    const role=explicit?.[1]?.trim()||mentioned[0]||known||command?.[1]?.trim()||workspace(state).role||(state.filters?.roles?.length===1?state.filters.roles[0]:null);
    return {role:role?canonical(role):null,available};
  }
  function gap(code,title,message,options=[]){return {code,title,message,options};}
  async function missingMatchingRole(role,state){
    const w=workspace(state),base=`“${role}”还没有可用分类器，暂时不能给出该方向的岗位匹配与差距结论。`;
    let pool;
    const pending=await Promise.resolve().then(()=>training?.list?.()).catch(()=>null)||{jobs:[]};
    const sameRole=value=>value===role||rolesInQuestion(role).length===1&&rolesInQuestion(value).includes(rolesInQuestion(role)[0]);
    const existing=(pending.jobs||[]).find(j=>sameRole(j.role)&&j.status!=='queued'&&!finished.has(j.status));
    if(existing)return {status:'partial',mode:'workspace',needsPreparation:true,message:`${base}\n已有训练任务正在${existing.status==='training'?'训练':'准备'}，等待完成并发布岗位数据后再匹配。`,gaps:[],sources:[]};
    try{pool=await trainingReadiness?.(role);}catch{}
    if(!pool||typeof pool.sufficient!=='boolean')return {status:'partial',mode:'workspace',needsPreparation:true,message:`${base}\n尚未完成训练数据检查，不能直接判断需要补采还是训练。`,gaps:[gap('classifier_missing','需要检查岗位候选数据','',[])],sources:[]};
    // Admission uses current source/index evidence, not a previous failed run.
    const canPrepare=pool.sufficient===true&&pool.requiresSemanticRecall!==true&&pool.candidates>=143&&pool.usable>=500;
    const needsCollection=pool.needsCollection===true;
    if(!canPrepare&&!needsCollection)return {status:'partial',mode:'workspace',needsPreparation:true,readiness:pool,message:base+'\n'+(pool.message||'岗位技能职责召回尚未完成；不能据此启动训练或要求补采。'),gaps:[gap('training_probe_pending',role+' · 数据探测待完成',pool.message||'')],sources:[]};
    const counts=[pool.sources?.filter(s=>s.relation==='possible').length?'历史相关采集检索词：'+[...new Set(pool.sources.filter(s=>s.relation==='possible').flatMap(s=>s.keywords))].join('、')+'。':'',pool.usable!=null?`累计全库可用去重正文 ${pool.usable} 条；`:'',pool.candidates!=null?`TextCNN技能与职责双路相似度的调和平均达到0.36：去重疑似 ${pool.candidates} 条（不是已确认正例）。`:pool.message].filter(Boolean).join('');
    let action;
    let preparationError=false;
    try{if(canPrepare){
      const current=w.actions.find(a=>a.operation==='training'&&sameRole(a.role)&&a.status==='pending'&&a.expiresAt>now());
      action=current?briefAction(current):(await prepare({operation:'training',role},state)).action;
      if(action){const saved=w.actions.find(a=>a.id===action.id);if(saved)saved.preflightRequired=true;}
    }else if(needsCollection&&collectionControl){
      const previous=w.matchingPrerequisites?.[role],current=(state.actions||[]).find(a=>a.id===previous?.id&&a.status==='pending'&&a.expires_at>now());
      action=current?{...previous,status:current.status}:(await collectionControl.prepare({action:'create_start',label:role,keywords:role.split('/').filter(Boolean),city_scope:'all',platform_scope:'all'},state,`创建并启动${role}岗位补充采集任务，覆盖全国所有已支持城市和平台`,{preservePending:true})).action;
      if(action){w.matchingPrerequisites??={};w.matchingPrerequisites[role]=action;}
    }}catch{preparationError=true;}
    const next=canPrepare?'疑似候选已通过标注准入，可确认标注并训练；标注后至少125条正例且质量验收通过，才分类发布岗位快照。':'可用正文或已核验目标候选不足，建议先补充采集该方向岗位后重新检查。';
    return {status:'partial',mode:action&&!action.operation?'collection':'workspace',needsPreparation:true,readiness:pool,message:`${base}\n${counts}\n${next}${action?'请在下方确认；当前尚未启动。':preparationError?'本轮确认卡准备失败，已有回答保留，尚未启动操作。':''}`,action,gaps:[gap(canPrepare?'classifier_missing':'training_samples_insufficient',`${role} · ${canPrepare?'待准备训练':'待补充数据'}`,counts)],sources:[]};
  }
  async function prepare(args,state,body={}){
    if(!Object.hasOwn(labels,args.operation))throw Error('不支持的工作台操作');
    const w=workspace(state),operation=args.operation;
    if(operation==='discovery'||operation==='sources')return {status:'ready',mode:'workspace',message:operation==='discovery'?'已打开岗位方向探索。':'已打开采集与清洗数据明细。',open:operation,sources:[]};
    if(w.matchingId){const latest=(await matching.status()).runs.find(r=>r.sessionId===w.matchingSessionId);if(latest)w.matchingId=latest.id;}
    if(operation==='classifiers'){
      const artifact={id:randomUUID(),kind:'classifiers',title:'可用分类器',createdAt:now()};w.artifacts=w.artifacts.filter(a=>a.kind!=='classifiers');w.artifacts.unshift(artifact);
      return {status:'ready',mode:'workspace',message:'可用分类器已放入结果面板。',artifact,sources:[]};
    }
    if(['assessment','resume_matching','cancel_matching','resume_training','cancel_training','delete_classifier'].includes(operation)){
      let payload={},role=w.matchingRole||w.role;
      if(operation==='delete_classifier'){role=(await resolveRole(String(body.message||''),state,args.role)).role;if(!role)return {status:'clarification',mode:'workspace',message:'请提供要删除的分类器名称。',sources:[]};}
      else if(operation.endsWith('training')){const candidates=w.artifacts.filter(a=>a.kind==='training'),a=args.artifactId?candidates.find(a=>a.id===args.artifactId):candidates.find(a=>args.role===a.role||String(body.message||'').includes(a.role))||candidates[0];if(!a)return {status:'clarification',mode:'workspace',message:'本会话没有该训练任务。',sources:[]};payload={id:a.jobId};role=a.role;}
      else{if(!w.matchingId)return {status:'clarification',mode:'workspace',message:'请先上传简历建立本会话匹配。',sources:[]};payload={id:w.matchingId};if(operation==='assessment'){const result=await matching.result(w.matchingId);if(result.version==='resume-bm25-skills-v1')return {status:'ready',mode:'workspace',message:'本轮已完成全部岗位的技能关键词匹配，可查看每项命中依据；补充画像后会重新计算。',sources:[]};payload.keys=args.keys??result.jobs.slice(0,10).map(j=>j.key);if(!Array.isArray(payload.keys)||!payload.keys.length||payload.keys.length>10||new Set(payload.keys).size!==payload.keys.length||payload.keys.some(k=>!result.jobs.some(j=>j.key===k)))throw Error('请选择本会话匹配结果中最多10个岗位');}}
      const action={id:randomUUID(),operation,role,payload,status:'pending',createdAt:now(),expiresAt:now()+30*60*1000,message:operation==='delete_classifier'?`确认删除“${role}”分类器？`:`${labels[operation]}“${role}”${operation==='assessment'?`的 ${payload.keys.length} 条候选`:''}？`};
      if(operation.endsWith('training'))action.jobId=payload.id;
      for(const old of w.actions)if(old.status==='pending'&&old.operation===operation){old.status='cancelled';delete old.payload;}
      w.actions.push(action);w.actions=w.actions.slice(-30);return {status:'ready',mode:'workspace',message:action.message,action:briefAction(action),sources:[]};
    }
    if(operation==='quality'){
      const report=await quality();const artifact={id:randomUUID(),kind:'quality',reportId:report.id,title:'数据质量报告',createdAt:now()};w.artifacts.unshift(artifact);w.artifacts=w.artifacts.slice(0,30);
      return {status:'ready',mode:'workspace',message:`已检查 ${Number(report.total).toLocaleString()} 条岗位，${Number(report.problemJobs).toLocaleString()} 条存在质量提示。`,artifact,gaps:report.usable?.body<report.total?[gap('body_missing','部分岗位缺少可用正文',`${report.total-report.usable.body} 条不能用于可靠的技能提取。`,[{label:'检查采集进度',prompt:'查看采集任务列表'}])]:[],sources:[]};
    }
    if(['status','profile'].includes(operation))return {status:'ready',mode:'workspace',message:operation==='profile'?(w.matchingId?'已打开本会话人才画像。':'本会话还没有人才画像，请上传简历并说明目标岗位。'):'已读取本会话关联任务。',open:operation,sources:[]};
    const {role,available}=operation==='training'
      ?{role:args.role?validateTrainingRole(args.role):null,available:[]}
      :await resolveRole(String(body.message||''),state,args.role);
    if(operation==='matching'&&(body.resume!=null||resumeMessage(String(body.message||''))!==null))w.pendingResume=body.resume??resumeMessage(String(body.message||''));
    if(!role)return {status:'clarification',mode:'workspace',message:'这次要处理哪个目标岗位？',gaps:[gap('role_required','选择目标岗位','',available.map(role=>({label:role,prompt:operation==='training'?`训练${role}分类器`:operation==='matching'?`匹配${role}岗位`:`生成${role}岗位洞察`})))],sources:[]};
    // Never silently use the previous role when a new one was explicitly given.
    if(operation==='matching'&&!available.includes(role))return missingMatchingRole(role,state);
    if(operation!=='training'&&!available.includes(role))return {status:'clarification',mode:'workspace',message:`“${role}”尚无可用分类器。`,gaps:[gap('classifier_missing','缺少目标岗位分类器','完成标注与训练后，才能可靠筛选目标岗位。',[{label:'准备训练',prompt:`训练${role}分类器`}])],sources:[]};
    if(operation==='analysis'||operation==='matching'){w.role=role;state.filters={roles:[role]};}
    if(operation==='analysis'){
      const state=await startAnalysis({inputFile:'kb://all',role,analysisMode:'full',sheetName:'岗位数据'});
      const artifact={id:randomUUID(),kind:'analysis',role,title:`${role} · 岗位洞察`,createdAt:now(),reused:!!state.reused};w.artifacts=w.artifacts.filter(a=>!(a.kind==='analysis'&&a.role===role));w.artifacts.unshift(artifact);w.artifacts=w.artifacts.slice(0,30);
      return {status:'ready',mode:'workspace',message:state.reused?'已复用同一分类器版本的分析快照。':'岗位分析已启动，完成后可在本会话查看。',artifact,sources:[]};
    }
    const resume=body.resume??resumeMessage(String(body.message||''))??w.pendingResume;
    if(operation==='matching'&&!w.matchingId&&!resume)return {status:'clarification',mode:'workspace',message:'请上传简历或粘贴简历正文，接着发送目标岗位名称。',sources:[]};
    if(operation==='matching'){
      w.matchingTargets??={};if(w.matchingRole&&w.matchingId)w.matchingTargets[w.matchingRole]={id:w.matchingId,sessionId:w.matchingSessionId};
    }
    const target=operation==='matching'?w.matchingTargets[role]:null;
    const action={id:randomUUID(),operation,role,status:'pending',createdAt:now(),expiresAt:now()+30*60*1000,message:operation==='training'?`训练“${role}”分类器？固定标注500条，使用DeepSeek与Qwen，完成后显示Token费用。`:`${w.matchingId?'更新本会话画像并重新匹配':'解析简历并匹配'}“${role}”？将发送脱敏资料给DeepSeek，完成后显示Token费用。`,
      ...(operation==='training'?{nameContract:trainingNameContract}:{}),payload:operation==='training'?{}:target?{id:target.id,message:String(body.message||'请根据补充资料完善人才画像'),documents:resume?[{name:'补充资料',text:resume}]:[]}:{resume:resume||await profileContext(state),filename:body.filename||'简历'}};
    // Stored only in the encrypted session. Never return attached text in cards.
    for(const a of w.actions)if(a.status==='pending'&&a.operation===operation&&a.role===role){a.status='cancelled';delete a.payload;}
    if(operation==='matching')delete w.pendingResume;w.actions.push(action);w.actions=w.actions.slice(-30);
    return {status:'ready',mode:'workspace',message:action.message,action:briefAction(action),sources:[]};
  }
  function turnFor(record,result,message){
    const turn={turnId:randomUUID(),conversationId:record.id,assistant_flow_version:9,execution:'local',answer:result.message,filters:record.state.filters||{},trace:[],result};
    record.turns.push({message:redactPersonalInfo(message),turn,context:conversationSnapshot(record.state),at:now()});record.turns=record.turns.slice(-80);record.updated=now();
    record.state.history=[...(record.state.history||[]),{role:'user',text:redactPersonalInfo(message).slice(0,1500)},{role:'assistant',text:turn.answer}].slice(-12);return turn;
  }
  async function readMatches(state,semantic,message){
    const w=workspace(state);if(!w.matchingId)return {status:'clarification',mode:'workspace',message:'本会话还没有匹配结果。请先上传简历，保留后再查询或补充。',sources:[]};
    w.matchingFilters=normalizeMatchingFilters(w.matchingFilters||{},semantic.workspace_filters||{});
    w.matchingExcludeFilters=normalizeMatchingFilters(w.matchingExcludeFilters||{},semantic.workspace_exclude_filters||{});
    const targets=w.matchingTargets||{[w.matchingRole]:{id:w.matchingId,sessionId:w.matchingSessionId}},runs=(await matching.status()).runs,sections=[],missing=[],sources=[];
    const roles=semantic.workspace_roles?.length?semantic.workspace_roles:w.matchingRoles?.length?w.matchingRoles:Object.keys(targets);
    for(const requested of roles){
      const {role,available}=await resolveRole('',state,requested),target=targets[role];
      if(!available.includes(role)){missing.push(await missingMatchingRole(role,state));continue;}
      if(!target){sections.push(`${role}：尚未建立对应匹配结果。`);continue;}
      const latest=runs.find(r=>r.sessionId===target.sessionId),id=latest?.id||target.id;
      let result;try{result=await matching.result(id);}catch{sections.push(`${role}：${latest?.message||'匹配尚未完成，可查看会话任务。'}`);continue;}
      if(result.profile_stale){sections.push(`${role}：画像已修改，以下为修改前的匹配结果；尚未按新画像重新匹配。`);}
      let jobs=coverageRankedJobs(result.jobs,result.coverage||{});
      const keyword=result.version==='resume-bm25-skills-v1',all=jobs.length,filters=w.matchingFilters;
      jobs=matchingFilteredJobs(jobs,filters,w.matchingExcludeFilters);
      const match=String(message).match(/第\s*([1-9]\d*)\s*(?:个|条|份|家)/),position=match?Number(match[1])-1:null;
      if(position!==null&&position>=jobs.length){sections.push(`${role}：当前筛选结果没有第${position+1}条，请重新指定。`);continue;}
      if(/这份|这个岗位|这条/.test(message)&&position===null&&jobs.length>1){sections.push(`${role}：要解释哪一条岗位？请回复“第1条”这样的序号。`);continue;}
      const requestedCount=String(message).match(/(?:挑|选|推荐|找|看)(?:出|择)?\s*([1-9]|10|一|二|两|三|四|五|六|七|八|九|十)\s*(?:家|份|条|个)/)?.[1];
      const topCount=requestedCount?(Number(requestedCount)||({'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10})[requestedCount]):3;
      const selected=position===null?jobs.slice(0,topCount):[jobs[position]];sources.push(...selected.map(j=>({...j,role})));
      w.matchingViews??={};w.matchingViews[role]={runId:id,filters:structuredClone(filters),exclude_filters:structuredClone(w.matchingExcludeFilters),shownKeys:selected.map(j=>j.key),at:now()};
      const text=selected.map((j,i)=>{const assessment=result.coverage?.[j.key],c=requirementCoverage(assessment);return `**${position===null?i+1:position+1}. ${j.job_name} · ${j.company||'公司未提供'}**\n${keyword?'技能关键词匹配度':'匹配度'}：${c?.percentage!=null?`${c.percentage.toLocaleString('zh-CN',{maximumFractionDigits:1})}%（${c.matched}/${c.total}项${keyword?'技能关键词命中':'要求有证据支持'}）`:keyword?(c?.pending?'任职要求待完善，已识别项不能代表全部要求':'未识别出可计分的必需技能'):'待评估，当前仅有检索/重排顺序，不能换算能力百分比'}\n`+(assessment?.items||[]).map(r=>`- ${r.status==='met'?(keyword?'技能词命中':'有证据满足'):r.status==='partial'?'部分证据':'简历未体现'}：${r.requirement}。${r.reason}${r.resume_evidence?` 简历证据：“${r.resume_evidence}”`:''}`).join('\n');}).join('\n\n');
      const gaps=selected.flatMap(j=>(result.coverage?.[j.key]?.items||[]).filter(r=>!r.optional&&r.status!=='met')),counts=new Map();for(const g of gaps)counts.set(g.requirement,(counts.get(g.requirement)||0)+1);
      const suggestions=/补什么|学哪|提升|补强|差什么|差在哪/.test(message)?'\n\n优先核对的两项缺口：'+[...counts].sort((a,b)=>b[1]-a[1]).slice(0,2).map(([k,n])=>`${k}（当前选中岗位中有${n}条提到）`).join('；')+'。先确认是否已有未写入简历的证据，再决定学习或补做项目。':'';
      sections.push(`### ${role}\n\n${keyword?'分类器快照岗位':'重排后的候选'} ${all} 条，按本轮条件过滤后 ${jobs.length} 条。${jobs.length?'':'这只是当前召回候选范围，不能据此断言全库没有岗位；可扩大召回或检查数据。'}${keyword?'技能关键词匹配度按已识别的必需技能命中数计算；新结果仅在要求完成提取后计分，未完成时保留已识别项并标记待完善；不代表熟练度；':'匹配度按有证据完整满足的必需要求数计算；'}简历未体现不代表不会，也不表示录用概率。\n\n${text}${suggestions}`);
    }
    if(w.matchingFilters.employment_type?.includes('应届'))sections.push('应届标签不代表在读一定可投，仍需核对毕业时间和岗位原文要求。');
    const cards=missing.flatMap(r=>r.action?[r.action]:[]);
    return {status:missing.length?'partial':'ready',mode:cards[0]&&!cards[0].operation?'collection':'workspace',message:[...sections,...(missing.length?['接下来需要补齐的部分',...missing.map(r=>r.message)]:[])].join('\n\n'),action:cards[0],additionalActions:cards.slice(1),gaps:missing.flatMap(r=>r.gaps||[]),sources,filters:w.matchingFilters,exclude_filters:w.matchingExcludeFilters};
  }
  async function run(body,semantic=null){
    if(semantic?.plan?.kind==='catalog')return null;
    if(semantic&&['clarify','collection'].includes(semantic.route))return null;
    const id=body.conversationId||randomUUID();
    return repository.withLock(id,async()=>{
      let record=await repository.read(id);if(body.conversationId&&!record)throw Error('会话不存在，请新建会话');
      if(semantic?.snapshotUpdated!==undefined&&record?.updated!==semantic.snapshotUpdated)throw Error('会话已更新，请重新提问');
      record??={id,title:redactPersonalInfo(String(body.message||'求职会话')).slice(0,30),created:now(),updated:now(),state:{filters:{},history:[],recent:[],compared:[]},turns:[]};
      let operation=semantic?.workspace_operation||workspaceIntent(body.message,{hasResume:body.resume!=null,hasMatching:!!record.state.workspace?.matchingId});
      if(operation==='training'&&semantic?.route==='career'&&!semantic.training_intent)return null;
      if(/^(?:先)?(?:算了|别做|不要执行|取消(?:这些|以上|当前)?操作)[，,。！!\s]*(?:我再了解了解[，,。\s]*)?(?:这些操作先别做[。！!\s]*)?$/.test(String(body.message).trim())||/^先算了.*先别做/.test(String(body.message))){
        let count=0;for(const a of [...(record.state.workspace?.actions||[]),...(record.state.actions||[])])if(a.status==='pending'){a.status='cancelled';delete a.payload;count++;}
        delete record.state.insightPending;const turn=turnFor(record,{status:'ready',mode:'workspace',message:count?'已取消待确认操作。':'当前没有待确认操作；可以继续咨询。',sources:[]},body.message);await repository.write(record);turn.session=repository.metadata(record);return turn;
      }
      if(!operation)return null;
      if(body.editTurnId)record=reviseConversation(record,body,now);
      if(typeof body.message!=='string'||!body.message.trim()||body.message.length>40000||body.resume!=null&&(typeof body.resume!=='string'||body.resume.length>40000))throw Error('提问或附件文本长度无效');
      const w=workspace(record.state);
      let roles=semantic?.workspace_roles?.length?semantic.workspace_roles:rolesInQuestion(body.message);
      if(operation==='matching'&&!roles.length&&w.matchingRoles?.length)roles=w.matchingRoles;
      let result;
      if(operation==='matching_diagnosis')result=await explainMatchingDiagnosis(record.state,semantic,body);
      else if(operation==='profile_plan')result=await executeProfilePlan(record.state,semantic,body);
      else if(operation==='usage')result=await queryConversationUsage({record,repository,matching,training,query:semantic.usage_query});
      else if(operation==='matching_read')result=await readMatches(record.state,semantic||{},body.message);
      else if(operation==='matching'&&roles.length){
        const originalResume=w.pendingResume||[...w.actions].reverse().find(a=>a.status==='pending'&&a.operation==='matching'&&a.payload?.resume)?.payload.resume;
        const uploaded=body.resume??resumeMessage(String(body.message));
        const sharedResume=uploaded??(!w.matchingId&&originalResume?originalResume+'\n\n【本轮补充或修正】\n'+String(body.message):w.pendingResume);
        const results=[];for(const role of roles){if(sharedResume)w.pendingResume=sharedResume;results.push(await prepare({operation,role},record.state,{...body,...(sharedResume?{resume:sharedResume}:{})}));}
        w.matchingRoles=roles;const ready=results.filter(r=>!r.needsPreparation),missing=results.filter(r=>r.needsPreparation),ordered=[...ready,...missing],cards=ordered.flatMap(r=>r.action?[r.action]:[]);
        if(results.some(r=>r.status==='clarification'||r.needsPreparation)&&sharedResume)w.pendingResume=sharedResume;
        result={status:results.some(r=>r.status!=='ready')?'partial':'ready',mode:cards[0]&&!cards[0].operation?'collection':'workspace',message:[...ready.map(r=>r.message),...(missing.length?['接下来需要补齐的部分',...missing.map(r=>r.message)]:[])].join('\n\n'),action:cards[0],additionalActions:cards.slice(1),gaps:ordered.flatMap(r=>r.gaps||[]),sources:[]};
      }else if(operation==='training'){
        if(!semantic?.training_intent){
          result={status:'clarification',mode:'workspace',message:'训练目标尚未通过模型识别，请启用意图模型后重试，并说明目标岗位。尚未创建训练任务。',sources:[]};
        }else{
          const intent=validateTrainingIntent(semantic.training_intent,{message:body.message,state:record.state,now:now()});
          result=await prepare({operation,role:intent.role},record.state,body);
          if(intent.operation==='correct'&&result.action){
            const old=w.actions.find(a=>a.id===intent.action_id);old.status='cancelled';delete old.payload;old.receipt={message:'岗位名称已纠正，请使用新的确认卡。'};
          }
        }
      }else result=await prepare({operation},record.state,body);
      const turn=turnFor(record,result,body.resume!=null?'［上传简历］ '+body.message:resumeMessage(body.message)!==null?'［粘贴简历］':body.message);
      if(operation==='usage')turn.trace=[{tool:'conversation_usage',status:result.status,rows:result.usage_report.items.length}];
      if(operation==='profile_plan')turn.trace=result.steps;
      if(operation==='matching_diagnosis')turn.trace=result.steps;
      turn.context_domain=['training','resume_training','cancel_training','classifiers','delete_classifier'].includes(operation)?'training':['matching','matching_read','matching_diagnosis','profile','profile_plan','assessment','resume_matching','cancel_matching'].includes(operation)?'matching':null;
      applyContextUpdate(record.state,semantic);
      if(semantic?.diagnostic){turn.intent_recognition=semantic.diagnostic;turn.usage=assistantUsage({requests:[...(semantic.diagnostic.additional_requests||[]),...(semantic.diagnostic.http_status?[semantic.diagnostic]:[])]});}
      if(result.editUsage||result.modelUsage){const a=turn.usage||{input:0,output:0,estimate:0,unknown:0,requests:0},b=result.editUsage||result.modelUsage;turn.usage={...a,input:a.input+b.input,output:a.output+b.output,estimate:a.estimate==null||b.estimate==null?null:a.estimate+b.estimate,unknown:(a.unknown||0)+(b.unknown||0),requests:(a.requests||0)+(b.requests||0)};}
      await repository.write(record);turn.session=repository.metadata(record);return turn;
    });
  }
  async function explainMatchingDiagnosis(state,semantic,body){
    const query=validateMatchingDiagnosis({type:'matching_diagnosis',...semantic.diagnosis_query}),w=workspace(state),diagnostics=[],missing=[],steps=[];
    const modern=await explainProfileDiagnosis({w,query,matching,resolveRole:async requested=>(await resolveRole('',state,requested)).role,question:body.message,modelFactory:diagnosisModelFactory});
    if(modern)return modern;
    if(!w.matchingId)return {status:'clarification',mode:'workspace',operation:'matching_diagnosis',message:'本会话还没有已保存的匹配结果，需要先建立画像和匹配结果，才能判断推荐少的原因。',steps,sources:[]};
    const targets=w.matchingTargets||{[w.matchingRole]:{id:w.matchingId}},roles=query.workspace_roles.length?query.workspace_roles:Object.keys(targets);
    for(const requested of roles){
      const {role}=await resolveRole('',state,requested),target=targets[role];
      if(!target){missing.push(`${role}：本会话没有关联匹配结果，不能借用其他方向诊断。`);continue;}
      try{
        const snapshot=matching.diagnosticSnapshot?await matching.diagnosticSnapshot(target.id):{result:await matching.result(target.id),currentProfile:await matching.currentProfile?.(target.id)};
        if(!snapshot.result){missing.push(`${role}：尚无已保存的匹配结果，当前任务${snapshot.latestRun?.status||'状态未知'}。`);continue;}
        const publication=await Promise.resolve().then(()=>queryReadiness?.(role)).catch(()=>null);
        const d=await traceOperation('diagnose_matching_results',{role,run_id:snapshot.result.run?.id,include_more:query.include_more},()=>diagnoseMatchingResults({...snapshot,filters:normalizeMatchingFilters({},w.matchingFilters||{}),excludeFilters:normalizeMatchingFilters({},w.matchingExcludeFilters||{}),view:w.matchingViews?.[role],publication,includeMore:query.include_more}),{runType:'tool'});
        diagnostics.push(d);steps.push({tool:'diagnose_matching_results',status:'completed',role,rows:d.filtering.after,runId:d.provenance.run_id});
      }catch(error){missing.push(`${role}：诊断数据暂时无法读取，不能判断是岗位不足还是个人能力问题。`);steps.push({tool:'diagnose_matching_results',status:'failed',role});}
    }
    let answer='',modelUsage,status=missing.length?'partial':'ready';
    if(diagnostics.length){
      const model=diagnosisModelFactory?.({requestId:randomUUID()});
      if(model)try{
        const reply=await traceOperation('explain_matching_diagnosis',{question:body.message,diagnostics},()=>model.request(matchingDiagnosisPrompt,{question:redactPersonalInfo(body.message),include_more:query.include_more,diagnostics:diagnostics.map(matchingDiagnosisEvidence)},{maxTokens:1800,repairStringControls:true}),{runType:'chain'});
        if(typeof reply.answer!=='string'||!reply.answer.trim()||reply.answer.length>8000)throw Error('诊断解释格式无效');
        answer=reply.answer;steps.push({tool:'explain_matching_diagnosis',status:'completed'});
      }catch{status='partial';steps.push({tool:'explain_matching_diagnosis',status:'failed'});}
      finally{modelUsage=(await model.status().catch(()=>({}))).usage;}
      answer||=fallbackMatchingDiagnosis(diagnostics);
    }
    return {status,mode:'workspace',operation:'matching_diagnosis',message:[answer,...missing].filter(Boolean).join('\n\n'),diagnostics,steps,modelUsage,sources:[]};
  }
  async function executeProfilePlan(state,semantic,body){
    const plan=validateProfilePlan({type:'profile',steps:semantic.profile_plan?.steps},body.message),w=workspace(state);
    if(!w.matchingId)return {status:'clarification',mode:'workspace',operation:'profile_plan',message:'本会话还没有人才画像，请先上传简历。',steps:[],sources:[]};
    const messages=[],steps=[],changes=[];let editUsage,version,status='ready';
    for(const step of plan.steps){
      if(step.operation==='read_profile'){
        const current=await matching.currentProfile(w.matchingId);version=current.version;
        if(!plan.steps.some(s=>s.operation==='update_profile'))messages.push(`当前画像 v${current.revision}\n\n${profileMatchingText(current.profile)}`);
        steps.push({tool:'read_profile',status:'completed',version});
      }else if(step.operation==='update_profile'){
        const r=await matching.editProfile({id:w.matchingId,...step,message:body.message,shareConfirmed:true,requestId:randomUUID()});
        messages.push(r.message);steps.push({tool:'update_profile',status:r.status,version:r.version});changes.push(...r.changes);version=r.version;editUsage=r.usage;
        if(r.status==='failed'){status='failed';break;}
      }else if(step.operation==='rematch'){
        const r=await matching.rematchProfile({id:w.matchingId,shareConfirmed:true,requestId:randomUUID()});
        w.matchingId=r.id;w.matchingSessionId=r.sessionId;w.matchingTargets??={};w.matchingTargets[r.role]={id:r.id,sessionId:r.sessionId};
        w.artifacts=w.artifacts.filter(a=>a.kind!=='matching'||a.role!==r.role);w.artifacts.unshift({id:randomUUID(),kind:'matching',role:r.role,matchingId:r.id,matchingSessionId:r.sessionId,title:r.role+' · 简历匹配',createdAt:now()});
        messages.push(r.message);steps.push({tool:'rematch',status:'started',id:r.id});
      }else{const r=await readMatches(state,semantic,body.message);messages.push(r.message);steps.push({tool:'read_results',status:r.status});}
    }
    return {status,mode:'workspace',operation:'profile_plan',message:messages.join('\n\n'),steps,changes,profileVersion:version,editUsage,sources:[]};
  }
  async function decide({conversationId,actionId,decision}){
    if(!['confirm','cancel','retry'].includes(decision))throw Error('操作无效');
    return repository.withLock(conversationId,async()=>{
      const record=await repository.read(conversationId);if(!record)throw Error('会话不存在');
      const w=workspace(record.state),a=w.actions.find(a=>a.id===actionId);if(!a)throw Error('此操作不属于当前会话');
      if(decision==='retry'){
        if(a.status!=='failed'||!unstartedJob(a,(await training.list()).jobs||[]))throw Error('仅允许重试尚未启动的训练任务，请核对原任务进度');
        a.status='pending';a.expiresAt=now()+30*60*1000;a.retryable=false;
      }
      if(a.status!=='pending')return {conversationId,result:{mode:'workspace',action:briefAction(a)},answer:a.receipt?.message||'此操作已处理',session:repository.metadata(record)};
      if(now()>a.expiresAt){a.status='expired';delete a.payload;await repository.write(record);throw Error('操作已过期，请重新准备');}
      if(decision!=='cancel'&&a.operation==='training'&&a.nameContract!==trainingNameContract){
        a.status='expired';delete a.payload;a.receipt={message:'旧训练卡的岗位名称需要重新识别，请重新发送训练请求。'};await repository.write(record);throw Error(a.receipt.message);
      }
      if(['resume_training','cancel_training'].includes(a.operation))a.jobId??=a.payload?.id||a.receipt?.id;
      if(decision==='cancel'){a.status='cancelled';delete a.payload;a.receipt={message:'已取消。'};}
      else{
        // Durable execution marker prevents replay after a timeout/restart.
        a.status='executing';await repository.write(record);
        try{
          if(a.operation==='delete_classifier'){
            if(!removeClassifier)throw Error('服务未启用分类器删除');if((await training.list()).busy)throw Error('请等待训练结束后再删除分类器');
            await removeClassifier(a.role,{confirmed:true});a.receipt={message:`已删除“${a.role}”分类器。`};
          }else if(a.operation==='resume_training'||a.operation==='cancel_training'){
            const run=a.operation==='resume_training'?await training.resume(a.payload.id,{confirmed:true}):await training.cancel(a.payload.id);a.receipt={message:run.message||'训练操作已提交。',id:run.id};
          }else if(['assessment','resume_matching','cancel_matching'].includes(a.operation)){
            if(a.operation==='cancel_matching'){const current=await matching.status();if(current.active?.id!==a.payload.id)throw Error('当前运行的匹配不属于本会话，未停止');await matching.cancel();a.receipt={message:'已请求停止本会话匹配。'};}
            else{const run=a.operation==='assessment'?await matching.assess({...a.payload,shareConfirmed:true,requestId:a.id}):await matching.resume({...a.payload,shareConfirmed:true});a.receipt={message:run.message||'匹配操作已提交。',id:run.id};}
          }else if(a.operation==='training'){
            if(a.preflightRequired){const checked=await trainingReadiness?.(a.role,{allowPrepare:false});if(checked?.sufficient!==true)throw Error(checked?.message||'候选准入已变化，请重新检查；未启动标注训练');}
            const job=a.jobId?(await training.list()).jobs.find(j=>j.id===a.jobId):await training.enqueue({taskId:'all',inputFile:'kb://all',role:a.role,keywords:a.role,rows:await rows(),label:'全岗位知识库'});
            if(!job)throw Error('原训练任务不存在，请重新准备');
            a.jobId=job.id;await repository.write(record);const run=await training.start(job.id,{confirmed:true});a.receipt={message:'分类器训练已启动。',id:run.id};
            w.artifacts.unshift({id:randomUUID(),kind:'training',jobId:run.id,role:a.role,title:a.role+' · 分类器训练',createdAt:now()});
          }else{
            const run=a.payload.id?await matching.message({...a.payload,shareConfirmed:true,requestId:a.id}):await matching.start({...a.payload,role:a.role,shareConfirmed:true,requestId:a.id});
            w.matchingId=run.id;w.matchingSessionId=run.sessionId;w.matchingRole=a.role;w.matchingTargets??={};w.matchingTargets[a.role]={id:run.id,sessionId:run.sessionId};a.receipt={message:run.message||'简历匹配已启动。',id:run.id};
            w.artifacts=w.artifacts.filter(v=>v.kind!=='matching'||v.role!==a.role);w.artifacts.unshift({id:randomUUID(),kind:'matching',role:a.role,matchingId:run.id,matchingSessionId:run.sessionId,title:a.role+' · 简历匹配',createdAt:now()});
          }
          a.status='submitted';
        }catch(error){
          a.status='failed';a.retryable=!!unstartedJob(a,(await training.list().catch(()=>({jobs:[]}))).jobs||[]);
          const reason=String(error.message).replace(/sk-[\w.-]+/g,'[密钥隐藏]').slice(0,250);
          a.receipt={message:a.retryable?`训练尚未启动：${reason}。处理后可重试原任务。`:`提交未确认成功：${reason}。请核对任务进度，不会自动重发。`};
        }
        delete a.payload;
      }
      w.artifacts=w.artifacts.slice(0,30);const turn=turnFor(record,{status:a.status==='failed'?'failed':'ready',mode:'workspace',message:a.receipt.message,action:briefAction(a)},decision==='cancel'?'取消任务':decision==='retry'?'重试尚未启动的训练任务':'确认执行任务');
      await repository.write(record);turn.session=repository.metadata(record);return turn;
    });
  }
  async function status(id){
    const record=await repository.read(id);if(!record)throw Error('会话不存在');const w=record.state.workspace||{},artifacts=[];
    let latestMatching=null;if(w.matchingId){const s=await matching.status();latestMatching=s.runs.find(r=>r.sessionId===w.matchingSessionId)||s.runs.find(r=>r.id===w.matchingId);}
    const jobs=(w.artifacts||[]).some(a=>a.kind==='training')||(w.actions||[]).some(a=>a.operation==='training'&&a.jobId)?(await training.list()).jobs:[];
    for(const a of w.artifacts||[]){
      try{
        if(a.kind==='analysis'){const s=await analysisSelection({inputFile:'kb://all',role:a.role});artifacts.push({...a,...s.state,snapshotKey:s.snapshot?.snapshotKey,stale:s.snapshot?.reusable===false});}
        else if(a.kind==='matching'){const runs=(await matching.status()).runs,run=runs.find(r=>r.sessionId===(a.matchingSessionId||w.matchingSessionId))||runs.find(r=>r.id===(a.matchingId||w.matchingId));artifacts.push({...a,run,status:run?.status||'unavailable',message:run?.message});}
        else if(a.kind==='training'){
          const job=jobs.find(j=>j.id===a.jobId),parts=[job?.schemaUsage,job?.semanticUsage,job?.labelUsage].filter(Boolean);
          const run=job?{...job,...(parts.length?{operationUsage:parts.reduce((total,u)=>({input:total.input+Number(u.input||0),output:total.output+Number(u.output||0),estimate:total.estimate+Number(u.estimate||0),unknown:total.unknown+Number(u.unknown||0)}),{input:0,output:0,estimate:0,unknown:0})}:{})}:null;
          if(run?.status==='completed'&&run.eligible&&queryReadiness){
            const data=await queryReadiness(a.role);run.classifierStatus='completed';run.dataReadiness=data.status;run.progress=data.preparation?.progress?{...data.preparation.progress,phase:'岗位分类'}:null;
            run.updatedAt=data.preparation?.updatedAt||run.updatedAt;
            run.status=data.status==='ready'?'completed':data.status==='preparation_failed'||data.status==='classifier_missing'?'data_failed':data.preparation?.status==='classifying'?'classifying':'preparing_data';
            run.message=data.status==='ready'?`岗位数据可查询，已纳入 ${data.publication.included} 条`:run.status==='data_failed'?`分类器训练已完成，数据准备暂不可用：${data.error||'分类器当前不可用'}`:data.preparation?.message||'分类器训练已完成，正在准备岗位数据';
          }
          artifacts.push({...a,run,status:run?.status||'unavailable',message:run?.message});
        }
        else artifacts.push({...a,status:'completed'});
      }catch(error){artifacts.push({...a,status:'failed',message:String(error.message).slice(0,250)});}
    }
    if(queryReadiness)for(const role of new Set((record.state.insightPending?.plan?.queries||[]).filter(q=>q.metric!=='interviews').map(q=>q.role))){
      if(artifacts.some(a=>a.kind==='training'&&a.role===role))continue;
      const data=await queryReadiness(role);if(data.status==='classifier_missing')continue;
      artifacts.push({id:'preparation-'+role,kind:'preparation',role,title:role+' · 查询数据',status:data.status==='ready'?'completed':data.status==='preparation_failed'?'data_failed':data.preparation?.status==='classifying'?'classifying':'preparing_data',message:data.status==='ready'?'数据已就绪，可继续原问题':data.error||data.preparation?.message||'正在准备岗位数据',run:{progress:data.preparation?.progress}});
    }
    if(collectionControl&&record.state.collectionFocused){
      const id=record.state.collectionFocused;
      try{const result=await collectionControl.read('collection_task_status',{task_id:id},structuredClone(record.state));const task=result.task;if(task)artifacts.push({id:'collection-'+id,kind:'collection',taskId:id,title:task.label,status:task.status,message:task.waiting_human?'等待人工登录或验证':task.message,task});}
      catch(error){artifacts.push({id:'collection-'+id,kind:'collection',taskId:id,title:'采集任务',status:'unavailable',message:String(error.message).slice(0,250)});}
    }
    return {conversationId:id,capabilities:{taskControls:true},role:w.role,matchingId:latestMatching?.id||w.matchingId,artifacts,actions:(w.actions||[]).map(a=>briefAction({...a,retryable:a.status==='failed'&&!!unstartedJob(a,jobs),status:a.status==='pending'&&now()>a.expiresAt?'expired':a.status})),running:artifacts.filter(a=>!finished.has(a.status)).length};
  }
  async function artifact({conversationId,id,kind}){
    const s=await status(conversationId),item=s.artifacts.find(a=>a.id===id);if(!item)throw Error('此结果不属于当前会话');
    if(item.kind==='quality')return {item,report:await quality({reportId:item.reportId})};
    if(item.kind==='classifiers')return {item,roles:(await catalog()).roles.filter(r=>r.status==='ready')};
    if(item.kind==='analysis'){if(!item.snapshotKey)throw Error(item.message||'分析尚未完成');return {item,report:await analysisReport(item.snapshotKey)};}
    if(item.kind==='matching'){const id=item.run?.id||item.matchingId||s.matchingId;return {item,memory:await matching.conversation(id),...(kind==='profile'?{}:{result:await matching.result(id).catch(()=>null)})};}
    return {item};
  }
  async function profileContext(state){
    const w=state.workspace;if(!w?.matchingId)return '';
    const latest=(await matching.status()).runs.find(r=>r.sessionId===w.matchingSessionId);
    const memory=await matching.conversation(latest?.id||w.matchingId);
    return memory.profile?profileEvidenceText(memory.profile):'';
  }
  async function propose({conversationId,keys,operation='assessment',artifactId}){
    if(!['assessment','resume_training','cancel_training'].includes(operation))throw Error('不支持的任务操作');
    return repository.withLock(conversationId,async()=>{const record=await repository.read(conversationId);if(!record)throw Error('会话不存在');
      if(operation!=='assessment'&&!record.state.workspace?.artifacts?.some(a=>a.id===artifactId&&a.kind==='training'))throw Error('此训练任务不属于当前会话');
      const result=await prepare({operation,keys,artifactId},record.state);const turn=turnFor(record,result,operation==='assessment'?'核验当前列表选中的岗位匹配度':`${labels[operation]}：${result.action?.role||''}`);await repository.write(record);turn.session=repository.metadata(record);return turn;});
  }
  return {run,prepare,propose,decide,status,artifact,profileContext,readSavedMatches:readMatches,profileCatalog:matching?.profileCatalog,prepareMatchingGap:missingMatchingRole};
}
