import {attachmentMetadata,attachmentThumbnail,attachmentPresentation,renderSentAttachments} from './assistant-attachments.js?v=20261204-materials';
import {installMaterialPanel,bindMaterialReferences} from './assistant-materials.js?v=20261209-material-navigation';
import {fileIconMarkup} from './material-file-icons.js';
import {fetchJsonWithTimeout} from './http-client.js';
import {setAssistantMarkdown,sourceAnchorId} from './assistant-markdown.js?v=20261209-interview-citations';
import {renderInsightBlocks} from './assistant-insight-blocks.js?v=20261209-interview-chains';
import {addMessageActions} from './assistant-message-actions.js?v=20261029-inline-edit';
import {createMessageEditor} from './assistant-message-editor.js?v=20261209-edit-attachments';
import {requestAssistantStream} from './assistant-event-stream.js';
import {createLiveAssistantRun,collapseAssistantEvidence,foldAssistantProcess} from './assistant-live-run.js?v=20261211-visible-task-cards';
import {trainingOnlyTurn} from './workspace-training-card.js?v=20261130-training-lifecycle';
import {assistantTaskStatus,assistantExecutionLabel} from './assistant-task-status.js';
import {collectionActions,applyCollectionTurnUpdate} from './collection-turn-update.js';
import {renderAnswerQuality} from './assistant-answer-quality.js';
import {salarySampleSummary} from './salary-sample-summary.js';
import {renderJobSource} from './assistant-job-source.js?v=20261204-source-panel';
import {installCareerWorkspace} from './career-workspace.js?v=20261211-training-recovery';
import {installHistoryResize} from './history-sidebar-resize.js?v=20261209-drag-collapse';
import {preparationCardHtml,updatePreparationCard,installPreparationCards} from './consultation-preparation.js?v=20261210-classifier-scope';
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const k=v=>Number.isFinite(v)?`${v.toFixed(2)}K/月`:'样本不足／未提供';
const toolNames={salary:'薪资统计',distribution:'岗位分布',companies:'公司排行',skills:'技能频次',count:'岗位数量',knowledge_catalog:'知识库范围',compare_role_markets:'跨岗位薪资与技能比较',search_jobs:'岗位检索',market_statistics:'市场统计',match_resume:'简历技能匹配',compare_jobs:'岗位对比',prepare_plan:'准备计划'};
Object.assign(toolNames,{collection_tasks:'采集任务列表',collection_task_status:'采集进度',collection_task_logs:'采集日志',collection_prepare_action:'准备操作方案（未执行）',collection_edit_draft:'更新采集方案（未执行）'});
Object.assign(toolNames,{salary_benchmark:'同条件薪资对标',job_details:'补查岗位原文'});
Object.assign(toolNames,{task_status:'任务目标与进度',data_quality_report:'数据准入审计'});
Object.assign(toolNames,{collection_local:'核对采集请求与任务方案'});
Object.assign(toolNames,{search_interviews:'牛客面经检索与题频'});
Object.assign(toolNames,{search_raw_candidates:'原始岗位候选只读检索'});
Object.assign(toolNames,{career_workspace:'求职任务与结果',request_capability_handoff:'转交处理能力'});
Object.assign(toolNames,{collection_source_history:'历史采集来源快照',collection_suspected_candidates:'疑似岗位数据量评估',search_materials:'检索上传资料',read_material:'读取资料正文',material_answer:'整理资料说明'});
let careerWorkspace=null;
let streamController=null;
function syncPreparationCard(action){for(const card of document.querySelectorAll('[data-preparation-card]'))if(card.dataset.preparationCard===action.id)updatePreparationCard(card,action);}
const channelNames={shixiseng:'实习僧',iguopin:'国聘',mohrss:'公共招聘网',jobonline:'就业在线',job51:'前程无忧',zhaopin:'智联招聘',liepin:'猎聘'};
const stateNames={pending:'等待确认',cancelled:'已取消',expired:'已过期',executing:'结果待核对',submitted:'请求已提交',completed:'已完成',partial:'部分完成',failed:'未确认成功'};
function collectionTaskCard(task){
  const channels=Object.entries(task.channel_counts||{}).filter(([name,count])=>Object.hasOwn(channelNames,name)||Number(count)>0);
  const statusLabel=task.collect_until_exhausted&&task.status==='partial'?'本轮受阻或预算暂停':task.collect_until_exhausted&&task.status==='completed'?'本轮条件已处理':{ready:'待启动',running:'采集中',paused:'已暂停',partial:'未达目标',completed:'已完成',stopping:'暂停中'}[task.status]||task.status;
  return `<article class="assistant-collection-task">
    <div class="assistant-collection-head"><button type="button" class="ghost" data-career-collection="${escape(task.id)}">${escape(task.label)} ↗</button><span>${escape(statusLabel)} · ${escape(task.stage||'待启动')}</span></div>
    <small>任务ID：${escape(task.id)}</small>
    <div class="assistant-metrics"><div><span>已发现候选</span><b>${Number(task.candidates||0).toLocaleString()} 条</b></div><div><span>去重入库</span><b>${Number(task.stored_rows||0).toLocaleString()} 条</b></div><div><span>采集范围</span><b>${task.collect_until_exhausted?'渠道可访问上限':`${Number(task.target_rows||0).toLocaleString()} 条`}</b></div></div>
    <p>${escape(task.message||'')}</p>${channels.length?`<div class="assistant-tags">${channels.map(([name,count])=>`<span>${escape(channelNames[name]||name)}：${escape(typeof count==='number'?count:JSON.stringify(count))}</span>`).join('')}</div>`:''}
    ${task.waiting_human?'<p class="assistant-warning">等待登录或验证</p>':''}
    <p class="assistant-muted">最终交付 ${Number(task.final_rows||0).toLocaleString()} 条 · 导出 ${escape({completed:'已完成',running:'进行中',failed:'失败'}[task.export_status]||task.export_status||'未提交')}<br>状态更新 ${escape(task.updated_at||'未提供')} · 计数刷新 ${escape(task.data_updated_at||'未提供')}<br>历史快照不自动代表当前状态</p>
    <button type="button" class="secondary" data-collection-query="${escape(task.id)}">查询最新进度</button></article>`;
}
function collectionActionCard(action){
  const c=action.config||action.task,expired=Date.now()>action.expires_at,status=expired&&action.status==='pending'?'expired':action.status;
  const cityText=escape((c?.cities||[]).join('、'));
  const cityDisplay=c?.city_scope==='all'?`<details><summary>全部已支持城市 · ${c.cities.length} 个</summary>${cityText}</details>`:cityText;
  const parameters=c?`<dl><dt>岗位 / 采集范围</dt><dd>${escape(c.label)} · ${c.collect_until_exhausted?'不设目标条数 · 按渠道可访问范围':`${Number(c.target_rows).toLocaleString()} 条`}</dd><dt>关键词</dt><dd>${escape((c.keywords||[]).join('、'))}</dd><dt>城市</dt><dd>${cityDisplay}</dd><dt>渠道</dt><dd>${escape((c.platforms||[]).map(p=>channelNames[p]||p).join('、'))}</dd><dt>节奏</dt><dd>${escape({safe:'保守',balanced:'均衡',fast:'快速'}[c.pace]||c.pace)}</dd></dl>`:'';
  return `<article class="assistant-collection-action" data-action-card="${escape(action.id)}" data-action-state="${escape(status)}" data-action-expires="${action.expires_at}">
    <div class="assistant-collection-head"><h3>${escape(action.title)}</h3><span>${escape(stateNames[status]||status)}</span></div>
    ${action.task?`<small>任务ID：${escape(action.task.id)}</small>`:''}
    ${status==='pending'?parameters:`<details><summary>查看方案参数 · ${escape(c?.label||'采集任务')}</summary>${parameters}<p class="assistant-muted">${escape(action.warning)}</p></details>`}
    ${status==='pending'?`<p class="assistant-muted">${escape(action.warning)}</p>`:''}
    ${action.receipt?`<p role="status">${escape(action.receipt.message)}</p>`:''}
    ${status==='pending'?`<div class="assistant-collection-buttons"><button type="button" class="primary" data-collection-action="${escape(action.id)}" data-decision="confirm">${action.action==='create'?'确认仅创建':action.action==='create_start'?'确认创建并启动':'确认执行'}</button><button type="button" class="secondary" data-collection-action="${escape(action.id)}" data-decision="cancel">取消</button><small>有效至 ${escape(new Date(action.expires_at).toLocaleTimeString())} · 尚未执行</small></div>`:''}</article>`;
}
function expireActionCards(){for(const card of document.querySelectorAll('[data-action-state="pending"]'))if(Date.now()>Number(card.dataset.actionExpires)){card.dataset.actionState='expired';card.querySelector('.assistant-collection-head>span').textContent='已过期，请重新准备';for(const button of card.querySelectorAll('[data-collection-action]'))button.disabled=true;}}
async function syncActionCards(){
  const id=conversationId,record=await request('/api/assistant/session',{action:'read',id});
  if(conversationId!==id)return;
  for(const row of record.turns)if(collectionActions(row.turn).length)patchCollectionTurn({...row.turn,turn_update:{turnId:row.turn.turnId}});
}
function patchCollectionTurn(turn){
  return applyCollectionTurnUpdate(document.querySelector('#assistantMessages'),turn,{
    renderCard:collectionActionCard,taskStatus:assistantTaskStatus,
    renderAnswer(item,value){
      setAssistantMarkdown(item.querySelector('.assistant-message-text'),value.answer,value.result?.sources||[],`assistant-turn-${++renderedTurns}`);
      const prompt=messagePrompts.get(item);
      addMessageActions(item,{role:'assistant',text:value.answer,notify:notice,...(prompt?{onRetry:()=>refillPrompt(prompt.message,prompt.hasAttachment)}:{})});
    }
  });
}
async function collectionAction(actionId,decision){
  if(busy||switching||uploading||!conversationId)return;
  busy=true;controls();notice(decision==='confirm'?'正在提交已确认方案…':'正在取消方案…');
  try{
    const turn=await request('/api/assistant/action',{conversationId,actionId,decision});
    conversationRevision=turn.session?.updated||conversationRevision;
    if(turn.turn_update)patchCollectionTurn(turn);
    else if(decision!=='cancel'){bubble('user','确认执行采集方案');renderTurn(bubble('assistant',''),turn);}
    await syncActionCards();await refreshSessions();notice('操作已提交');
  }catch(error){try{await syncActionCards();}catch{}notice(`操作结果需要核对：${error.message}。请先查询状态，勿重复启动。`);}
  finally{busy=false;controls();}
}
let serviceBase='',context=null,initialized=false,busy=false,uploading=false,conversationId='',resumePending=null,attachmentName='',modelConfigured=false;
let pendingAttachments=[],attachmentReading='';
let renderedTurns=0,conversationRevision=0;
let messageEdit=null,followLatest=true;
let profileEditContext=null;
function renderProfileEditContext(){
  const form=document.querySelector('#assistantForm');if(!form)return;
  let badge=form.querySelector('[data-profile-edit-context]');
  if(!profileEditContext){badge?.remove();return;}
  if(!badge){badge=document.createElement('div');badge.dataset.profileEditContext='';badge.className='assistant-profile-edit-context';form.prepend(badge);}
  badge.innerHTML=`<div><strong>正在调整画像</strong><span>${escape(profileEditContext.name)} · v${Number(profileEditContext.revision)}</span></div><button type="button" class="ghost" data-profile-edit-exit>退出画像编辑</button>`;
  badge.querySelector('button').disabled=busy;
  badge.querySelector('button').onclick=()=>{if(busy)return;const input=document.querySelector('#assistantMessage');if(input.value===profileEditContext?.message)input.value='';profileEditContext=null;renderProfileEditContext();rememberDraft();resizeComposer();input.focus();notice('已退出画像编辑，后续发送按普通咨询处理。');};
}
function stageProfileEdit(detail){
  if(busy||uploading||switching||messageEdit||resumePending!==null||pendingAttachments.length){notice('请先完成当前操作或移除待发送附件，再编辑画像。');return;}
  if(detail.conversationId!==conversationId)return;
  const input=document.querySelector('#assistantMessage');
  if(input.value.trim()&&input.value!==profileEditContext?.message){notice('输入框已有未发送内容，请先发送或清空；原草稿已保留。');return;}
  profileEditContext={...detail};input.value=detail.message;detail.accepted=true;
  renderProfileEditContext();rememberDraft();resizeComposer();input.focus();input.setSelectionRange(input.value.length,input.value.length);
}
async function submitProfileEdit(){
  const target={...profileEditContext},input=document.querySelector('#assistantMessage'),message=input.value.trim();
  if(!message||target.conversationId!==conversationId)return;
  if(resumePending!==null||pendingAttachments.length){notice('画像词图编辑暂不接收附件，请先移除附件或退出画像编辑后上传。');return;}
  document.querySelector('.assistant-welcome')?.remove();document.querySelector('.assistant-chat-shell').classList.remove('assistant-is-empty');
  bubble('user',message,{editable:false,prompt:message});
  const pending=bubble('assistant','正在整理画像修改差异…');busy=true;controls();renderProfileEditContext();input.disabled=true;scrollToLatest(true);
  try{
    const turn=await request('/api/assistant/workspace/profiles',{action:'edit',conversationId,profileId:target.profileId,baseVersion:target.baseVersion,message});
    if(turn.result?.status==='failed')throw Error(turn.answer||'画像修改未完成');
    profileEditContext=null;input.value='';renderProfileEditContext();drafts.delete(conversationId);
    conversationRevision=turn.session?.updated||conversationRevision;renderTurn(pending,turn);
    if(turn.session){sessions=[turn.session,...sessions.filter(s=>s.id!==turn.session.id)];renderSessions();}
    notice('请核对画像修改差异，确认后保存。');
  }catch(error){setAssistantMarkdown(pending.querySelector('.assistant-message-text'),'画像修改未完成：'+error.message+'。原画像未被本次提交覆盖，输入内容已保留。');notice(error.message);rememberDraft();}
  finally{busy=false;controls();renderProfileEditContext();resizeComposer();input.focus();}
}
const messagePrompts=new WeakMap();
let sessions=[],switching=false,sessionDialogId='',deletedSessionId='';
const drafts=new Map(),activeStorageKey='job-assistant-active-session-v1';
const notice=text=>{document.querySelector('#assistantNotice').textContent=text;};
function saveActive(){try{if(conversationId)localStorage.setItem(activeStorageKey,conversationId);else localStorage.removeItem(activeStorageKey);}catch{}}
function savedActive(){try{return localStorage.getItem(activeStorageKey)||'';}catch{return '';}}
function rememberDraft(){drafts.set(conversationId,{profileEditContext:profileEditContext?{...profileEditContext}:null,message:document.querySelector('#assistantMessage').value,resume:resumePending,name:attachmentName,attachments:pendingAttachments.map(a=>({...a})),edit:messageEdit?{index:[...document.querySelectorAll('#assistantMessages > .assistant-message-user')].indexOf(messageEdit.item),text:messageEdit.editor.value}:null,scroll:document.querySelector('.assistant-chat-stage').scrollTop});}
function restoreDraft(){
  const draft=drafts.get(conversationId);document.querySelector('#assistantMessage').value=draft?.message||'';resumePending=draft?.resume??null;attachmentName=draft?.name||'';pendingAttachments=draft?.attachments?.map(a=>({...a}))||[];renderAttachment();resizeComposer();
  profileEditContext=draft?.profileEditContext||null;renderProfileEditContext();
  if(draft?.edit){const item=document.querySelectorAll('#assistantMessages > .assistant-message-user')[draft.edit.index],prompt=messagePrompts.get(item);if(prompt)beginMessageEdit(item,draft.edit.text,prompt.hasAttachment,false);}
  if(draft)document.querySelector('.assistant-chat-stage').scrollTop=draft.scroll;updateScrollButton();
}
function endMessageEdit(focus=true){
  if(!messageEdit)return;const {item,editor,following,conditionsHidden}=messageEdit;messageEdit=null;editor.destroy();
  document.querySelector('#assistantConditions').hidden=conditionsHidden;
  for(const row of following){row.item.classList.toggle('hidden',row.hidden);row.item.inert=row.inert;}
  controls();
  if(focus)item.querySelector('[data-message-action="edit"]')?.focus({preventScroll:true});
}
function beginMessageEdit(item,message,hasAttachment=false,focus=true){
  if(busy||uploading||switching&&focus)return;
  if(messageEdit?.item===item){messageEdit.editor.focus();return;}
  endMessageEdit(false);
  const following=[];
  for(let next=item.nextElementSibling;next;next=next.nextElementSibling)following.push({item:next,hidden:next.classList.contains('hidden'),inert:next.inert});
  const conditions=document.querySelector('#assistantConditions');
  const edit={item,editor:null,following,hasAttachment,conditionsHidden:conditions.hidden};messageEdit=edit;conditions.hidden=true;
  edit.editor=createMessageEditor(item,{text:message,hasAttachment,onSend:()=>submit(edit),onCancel:()=>{endMessageEdit();notice('已取消编辑。');}});
  controls();
  if(focus){edit.editor.focus();const stage=document.querySelector('.assistant-chat-stage'),rect=item.getBoundingClientRect(),bounds=stage.getBoundingClientRect();if(rect.top<bounds.top||rect.bottom>bounds.bottom)item.scrollIntoView({block:'nearest'});updateScrollButton();}
  notice('在原消息中修改，点击发送后重新提问。');
}
function refillPrompt(message,hasAttachment=false){
  if(busy||uploading||switching)return;endMessageEdit(false);
  const input=document.querySelector('#assistantMessage');input.value=message;resizeComposer();input.focus();
  notice(hasAttachment?'已回填提问；旧附件不会重新上传，简历过期时请重新提供。':'已回填原提问，确认后发送。');
}
function conversationTitle(){document.querySelector('#assistantConversationTitle').textContent=sessions.find(s=>s.id===conversationId)?.title||'新对话';}
function historyOpen(open){
  const mobile=matchMedia('(max-width:900px)').matches,workspace=document.querySelector('.assistant-workspace');
  workspace.classList.toggle('assistant-history-open',open);workspace.classList.toggle('assistant-history-collapsed',!open);
  document.querySelector('#assistantHistoryBackdrop').hidden=!open||!mobile;
  const toggle=document.querySelector('#assistantHistoryToggle');toggle.setAttribute('aria-expanded',String(open));toggle.setAttribute('aria-label',open?'收起会话栏':'展开会话栏');
  document.querySelector('#assistantHistory').inert=!open;
  document.dispatchEvent(new CustomEvent('career-history-toggle',{detail:{open}}));
}
function renderSessions(){
  const root=document.querySelector('#assistantSessionList'),query=document.querySelector('#assistantSessionSearch').value.trim().toLocaleLowerCase();
  const rows=sessions.filter(s=>s.title.toLocaleLowerCase().includes(query));
  if(!rows.length){root.innerHTML=`<div class="assistant-history-empty"><span>◌</span><p>${query?'未找到匹配会话':'还没有历史会话'}</p><small>${query?'试试其他关键词':'开始聊天后，记录会出现在这里'}</small></div>`;return;}
  const start=new Date();start.setHours(0,0,0,0);const today=start.getTime(),day=86400000;let previous='';
  root.innerHTML=rows.map(s=>{
    const group=s.updated>=today?'今天':s.updated>=today-day?'昨天':s.updated>=today-7*day?'近7天':'更早';
    const heading=group!==previous?`<h3 class="assistant-history-group">${group}</h3>`:'';previous=group;
    return `${heading}<div class="assistant-session-row ${s.id===conversationId?'is-active':''}"><button type="button" class="assistant-session-select" data-session="${escape(s.id)}" ${s.id===conversationId?'aria-current="true"':''} ${busy||switching||uploading?'disabled':''} title="${escape(s.title)}"><span class="assistant-session-icon" aria-hidden="true">◷</span><span class="assistant-session-title">${escape(s.title)}</span><small>${s.turn_count}</small></button><button type="button" class="assistant-session-menu" data-session-menu="${escape(s.id)}" aria-label="管理会话：${escape(s.title)}" aria-haspopup="dialog" ${busy||switching||uploading?'disabled':''}>···</button></div>`;
  }).join('');
}
async function refreshSessions(){
  const result=await request('/api/assistant/sessions');if(!result.persistent)throw new Error('当前助手服务尚未支持历史会话，请更新并重启助手服务');
  sessions=result.sessions;renderSessions();conversationTitle();
}
function clearChat(){endMessageEdit(false);document.querySelector('#assistantMessages').innerHTML='';followLatest=true;document.querySelector('.assistant-chat-shell').classList.remove('assistant-is-empty');renderConditions({});}
function newConversation(){
  if(busy||uploading||switching)return;rememberDraft();conversationId='';conversationRevision=0;saveActive();clearChat();welcome();restoreDraft();conversationTitle();renderSessions();
  careerWorkspace?.switchSession('');
  notice('新对话已就绪，旧会话已保留。');if(matchMedia('(max-width:900px)').matches)historyOpen(false);document.querySelector('#assistantMessage').focus();
}
async function selectConversation(id){
  if(busy||uploading||switching||id===conversationId)return;
  rememberDraft();switching=true;controls();notice('正在恢复会话…');
  try{
    const record=await request('/api/assistant/session',{action:'read',id});
    conversationId=id;conversationRevision=record.updated;saveActive();clearChat();careerWorkspace?.switchSession(id);
    await careerWorkspace?.prepareHistory();
    for(const entry of record.turns){
      if(entry.turn.internal_subtask)continue;
      const receipt=['确认执行采集方案','取消采集方案','确认执行任务','取消任务','重试尚未启动的训练任务'].includes(entry.message);
      const controlReceipt=['停止训练：','继续训练：'].some(prefix=>entry.message?.startsWith(prefix));
      if((receipt||controlReceipt)&&careerWorkspace?.applyTrainingReceipt(entry.turn,true))continue;
      const display=attachmentPresentation(entry);if(!entry.turn.automatic)bubble('user',display.message,{editable:!receipt,prompt:display.message,hasAttachment:display.attachments.length>0,attachments:display.attachments,at:entry.at,turnId:entry.turn.turnId});const answer=bubble('assistant','');if(!receipt&&!entry.turn.automatic)messagePrompts.set(answer,{message:display.message,hasAttachment:display.attachments.length>0});renderTurn(answer,entry.turn,true);
    }
    if(!record.turns.length)welcome();else renderConditions({...record.turns.at(-1).turn,has_resume:record.has_resume});
    restoreDraft();conversationTitle();renderSessions();notice('已恢复历史与筛选条件。历史数据为当时快照，继续提问使用当前知识库；简历如已过期请重新提供。');
    if(matchMedia('(max-width:900px)').matches)historyOpen(false);
  }catch(error){notice(`恢复失败：${error.message}。当前会话未切换。`);}
  finally{switching=false;controls();}
}
function openSessionDialog(id){
  const session=sessions.find(s=>s.id===id);if(!session||busy||switching||uploading)return;
  sessionDialogId=id;document.querySelector('#assistantSessionForm').elements.title.value=session.title;document.querySelector('#assistantSessionDialogNotice').textContent='';document.querySelector('#assistantSessionDialog').showModal();
}
async function sessionAction(action){
  const button=document.querySelector(action==='rename'?'#assistantSessionRename':'#assistantSessionDelete'),info=document.querySelector('#assistantSessionDialogNotice');
  const id=sessionDialogId;button.disabled=true;
  try{
    await request('/api/assistant/session',{action,id,title:document.querySelector('#assistantSessionForm').elements.title.value});
    document.querySelector('#assistantSessionDialog').close();
    if(action==='delete'){
      drafts.delete(id);if(conversationId===id){conversationId='';saveActive();clearChat();welcome();restoreDraft();}
      deletedSessionId=id;const area=document.querySelector('#assistantHistoryNotice');area.innerHTML='已移除会话 <button type="button" id="assistantSessionUndo">撤销</button>';
      document.querySelector('#assistantSessionUndo').addEventListener('click',async()=>{
        try{await request('/api/assistant/session',{action:'restore',id:deletedSessionId});deletedSessionId='';area.textContent='会话已恢复。';await refreshSessions();}catch(error){area.textContent=`恢复失败：${error.message}`;}
      });
    }
    await refreshSessions();notice(action==='delete'?'会话已移除，可在侧栏撤销。':'会话名称已更新。');
  }catch(error){info.textContent=`操作失败：${error.message}`;}
  finally{button.disabled=false;}
}
async function request(path,body){
  const options=body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{};
  return fetchJsonWithTimeout(serviceBase+path,options,!body&&path.startsWith('/api/assistant/workspace/profiles?')?15000:path==='/api/assistant/attachment'?200000:path==='/api/assistant/workspace/action'?185000:100000);
}
async function requestChat(body,onEvent,signal){
  return requestAssistantStream(serviceBase+'/api/assistant/chat',body,onEvent,{signal});
}
function renderModel(model){
  modelConfigured=!!model.configured;
  const badge=document.querySelector('#assistantModelBadge');badge.textContent=modelConfigured?`${model.provider} · ${model.model}`:'本地模式';badge.title=modelConfigured?'问答使用此模型；简历匹配需确认后发送脱敏资料':'尚未配置问答模型；可读取本地结果，匹配需配置DeepSeek';
  const form=document.querySelector('#assistantModelForm');form.elements.provider.value=model.provider_id||'deepseek';form.elements.model.value=model.model||(model.provider_id==='qwen'?'':'deepseek-flash');
}
function bubble(role,text,{editable=false,prompt=text,hasAttachment=false,turnId='',attachments=[],at=Date.now()}={}){
  const item=document.createElement('article');item.className=`assistant-message assistant-message-${role}`;
  if(turnId)item.dataset.turnId=turnId;
  item.innerHTML=`<div class="assistant-message-label">${role==='user'?'你':'岗位助手'}</div><div class="assistant-message-text">${escape(text)}</div>`;
  if(role==='user')renderSentAttachments(item,attachments);
  if(role==='assistant')setAssistantMarkdown(item.querySelector('.assistant-message-text'),text);
  if(editable)messagePrompts.set(item,{message:prompt,hasAttachment,attachments:attachmentMetadata(attachments)});
  if(text)addMessageActions(item,{role,text,notify:notice,...(editable?{onEdit:()=>beginMessageEdit(item,prompt,hasAttachment)}:{})});
  if(role==='user'&&Number.isFinite(Number(at))){const time=document.createElement('time');time.className='assistant-message-time';time.dateTime=new Date(Number(at)).toISOString();time.textContent=new Date(Number(at)).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});item.querySelector('.assistant-message-actions')?.prepend(time);}
  const messages=document.querySelector('#assistantMessages');messages.append(item);scrollToLatest();return item;
}
function updateScrollButton(){const stage=document.querySelector('.assistant-chat-stage');document.querySelector('#assistantScrollLatest').hidden=stage.scrollHeight-stage.scrollTop-stage.clientHeight<160;}
function scrollToLatest(force=false){const stage=document.querySelector('.assistant-chat-stage');if(force||followLatest){stage.scrollTop=stage.scrollHeight;followLatest=true;}updateScrollButton();}
function welcome(){
  document.querySelector('.assistant-chat-shell').classList.add('assistant-is-empty');
  const hero=document.createElement('div');hero.className='assistant-welcome';
  hero.innerHTML='<div class="assistant-welcome-symbol" aria-hidden="true">✧</div><h3>从你的目标，找到下一步。</h3>';
  document.querySelector('#assistantMessages').append(hero);
}
function resizeComposer(){const input=document.querySelector('#assistantMessage');input.style.height='auto';input.style.height=`${Math.min(200,Math.max(70,input.scrollHeight))}px`;}
function controls(){expireActionCards();const locked=busy||uploading||switching;for(const id of ['assistantSubmit','assistantClear','assistantAttach'])document.querySelector('#'+id).disabled=locked||!!messageEdit&&id!=='assistantClear';document.querySelector('#assistantMessage').disabled=!!messageEdit;messageEdit?.editor.setBusy(locked);for(const button of document.querySelectorAll('[data-requires-idle],[data-workspace-prompt]'))button.disabled=locked;for(const button of document.querySelectorAll('[data-collection-action],[data-collection-query]'))button.disabled=locked||!!messageEdit||!!button.dataset.collectionAction&&button.closest('[data-action-card]').dataset.actionState!=='pending';const stop=document.querySelector('#assistantStop');if(stop){stop.hidden=!streamController;stop.disabled=!streamController;}document.querySelector('#assistantSubmit').hidden=!!streamController;renderSessions();}
function syncAttachments(){
  const docs=pendingAttachments.filter(a=>a.kind!=='image'&&!/\.(html?|tex|xlsx?|pptx?|doc)$/i.test(a.name));
  resumePending=docs.length?docs.map(a=>`［附件：${a.name}］\n${a.text}`).join('\n\n'):null;
  attachmentName=pendingAttachments.map(a=>a.name).join('、');
}
const fileIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M14 3H7a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V9z"/><path d="M14 3v6h6"/></svg>';
function renderAttachment(){
  const root=document.querySelector('#assistantAttachment');root.classList.toggle('hidden',!pendingAttachments.length&&!attachmentReading);
  root.innerHTML=pendingAttachments.map((a,i)=>`<div class="assistant-file-card" title="${escape(a.storagePath||a.name)}"><div class="assistant-file-preview">${a.preview?`<img src="${escape(a.preview)}" alt="${escape(a.name)}预览" />`:fileIconMarkup(a.name)}</div><div class="assistant-file-caption"><span class="assistant-file-type">${escape(a.name.split('.').pop().toUpperCase())}</span><span>${escape(a.name)}</span></div><button type="button" data-attachment-index="${i}" class="assistant-attachment-remove" aria-label="移除附件：${escape(a.name)}" title="移除附件" ${busy||uploading?'disabled':''}>×</button></div>`).join('');
  for(const button of root.querySelectorAll('button'))button.addEventListener('click',()=>{if(busy||uploading)return;pendingAttachments.splice(Number(button.dataset.attachmentIndex),1);syncAttachments();renderAttachment();rememberDraft();});
  if(attachmentReading)root.insertAdjacentHTML('beforeend',`<div class="assistant-file-reading" role="status"><span class="assistant-upload-spinner" aria-hidden="true"></span><span>正在读取 ${escape(attachmentReading)}…</span></div>`);
}
function restoreSubmittedDraft(message,attachments){
  const input=document.querySelector('#assistantMessage');
  if(busy||uploading||pendingAttachments.length||input.value.trim()){notice('请先发送或清空当前草稿，再恢复这次提问。');return;}
  pendingAttachments=attachments.map(a=>({...a}));syncAttachments();renderAttachment();input.value=message;resizeComposer();rememberDraft();input.focus();notice('已恢复提问和附件，请先核对上次执行状态，再决定是否发送。');
}
async function uploadResume(file){
  if(!file||busy||uploading)return;
  uploading=true;attachmentReading=file.name;controls();renderAttachment();
  const isImage=/\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(file.name);
  notice(isImage?'正在使用DeepSeek OCR识别图片…':'正在本机解析附件…');
  try{
    if(pendingAttachments.length>=8)throw Error('每轮最多添加8个附件');
    if(isImage&&context&&context.image_ocr!==true)throw Error('当前后台尚未启用图片OCR，请更新并重启后台后再上传图片；文字文档仍可使用');
    const extended=/\.(docx?|xlsx?|pptx?|html?|tex)$/i.test(file.name);
    if(file.size>(isImage||extended?10:3)*1024*1024||!(/\.(txt|md|pdf|docx?|xlsx?|pptx?|html?|tex|png|jpe?g|webp|gif|bmp|tiff?)$/i.test(file.name)))throw Error('支持PDF、Word、Excel、PowerPoint、网页、LaTeX、文本及图片；Office、源码及图片最大10MB，PDF和文本最大3MB。');
    const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    const encoded=btoa(binary),parsed=await request('/api/assistant/attachment',{filename:file.name,base64:encoded});
    if(pendingAttachments.reduce((n,a)=>n+a.text.length,0)+parsed.text.length>38000)throw Error('本轮附件文字合计过长，请分轮发送');
    pendingAttachments.push({name:parsed.filename,text:parsed.text,kind:isImage?'image':'document',extraction:parsed.extraction||'local',usage:parsed.usage,preview:isImage?await attachmentThumbnail(file):'',materialId:parsed.material?.id,storagePath:parsed.material?.storage_path});
    syncAttachments();rememberDraft();notice(isImage?`已识别 ${parsed.pages} 页 · OCR费用约 ¥${Number(parsed.usage?.estimate||0).toFixed(4)}`:'附件已读取，发送后开始处理');
  }catch(error){notice(`附件未读取成功：${error.message}`);bubble('assistant',`附件未读取成功：${error.message}`);}
  finally{uploading=false;attachmentReading='';controls();renderAttachment();}
}
async function uploadFiles(files){for(const file of files)await uploadResume(file);}
function renderConditions(turn){
  if(turn.result?.mode==='consultation'&&turn.discussion_context){
    const scope=turn.discussion_context;
    const tags=[scope.roles?.length?`<span>咨询岗位：${escape(scope.roles.join(' / '))}</span>`:'',scope.cities?.length?`<span>查询城市：${escape(scope.cities.join(' / '))}</span>`:'',scope.stage_comparison?'<span>实习与正式岗位分别统计</span>':''];
    const root=document.querySelector('#assistantConditions');root.innerHTML=tags.join('');root.hidden=!tags.some(Boolean);return;
  }
  const labels={roles:'岗位方向',city:'城市',cities:'可选城市',exclude_cities:'排除城市',candidate_education:'本人学历（门槛核对）',education:'岗位学历要求',experience:'经验',years:'工作年限',employment_type:'用工',career_stage:'求职阶段',graduation_year:'毕业届次',salary_min_k:'月薪中点下限',salary_max_k:'月薪中点上限'};
  const tags=Object.entries(turn.filters||{}).filter(([f,v])=>v!=null&&v!==''&&!['career_stage','graduation_year'].includes(f)).map(([f,v])=>`<span>${escape(labels[f]||f)}：${escape(Array.isArray(v)?v.join(' / '):v)}${f==='years'?'年':f.startsWith('salary_')?'K':''}</span>`);
  if(turn.knowledge_snapshot?.available)tags.push(`<span>岗位快照 ${Number(turn.knowledge_snapshot.baseline_rows).toLocaleString('zh-CN')} 条${turn.knowledge_snapshot.stale?' · 待更新':''}</span>`);
  if(turn.has_resume)tags.push('<span>已添加简历</span>');
  if(turn.goal?.stage)tags.push(`<span>${turn.goal.analysis_mode==='market'?'统计范围':'目标'}：${escape({internship:'实习',campus:'正式校招',social:'社招',formal:'正式岗位',all:'不限招聘阶段'}[turn.goal.stage]||turn.goal.stage)}${turn.filters?.graduation_year?` · ${turn.filters.graduation_year}届`:''} · ${escape({day:'日薪',hour:'时薪',month:'月薪',year:'年包'}[turn.goal.salary_period]||'薪资周期待明确')}</span>`);
  const root=document.querySelector('#assistantConditions');root.innerHTML=tags.join('');root.hidden=!tags.length;
}
function renderTurn(item,turn,replay=false,nested=false){
  if(turn.requirement_outcomes?.some(o=>o.status!=='completed')){const label=item.querySelector('.assistant-live-run summary span');if(label)label.textContent='本轮已有结果，仍有待完成事项';}
  if(turn.subturns?.length){
    if(turn.turnId)item.dataset.answerTurnId=turn.turnId;
    const text=item.querySelector('.assistant-message-text');text.replaceChildren();
    for(const part of turn.subturns){
      const section=document.createElement('section');section.className='assistant-subanswer';section.setAttribute('aria-label',part.request);
      const content=document.createElement('div');content.className='assistant-message-text';section.append(content);text.append(section);
      renderTurn(section,{...part.turn,usage:null},replay,true);
    }
    if(turn.usage){const u=turn.usage,line=document.createElement('p');line.className='assistant-muted';line.textContent=`本次输入 ${Number(u.input||0).toLocaleString()} / 输出 ${Number(u.output||0).toLocaleString()} Token · ${u.estimate===null?'模型单价未配置':`估算 ¥${Number(u.estimate||0).toFixed(4)}（非账单）`}`;item.append(line);}
    addMessageActions(item,{role:'assistant',text:turn.answer,notify:notice});controls();scrollToLatest();return;
  }
  if(careerWorkspace?.applyTrainingReceipt(turn,replay)){item.remove();renderConditions(turn);scrollToLatest();return;}
  if(turn.turnId)item.dataset.answerTurnId=turn.turnId;
  item.querySelector('[data-live-preparation]')?.remove();
  const sourcePrefix=`assistant-turn-${++renderedTurns}`;
  if(turn.blocks?.length)renderInsightBlocks(item.querySelector('.assistant-message-text'),turn.blocks,{markdown:setAssistantMarkdown,sources:turn.result?.sources||[],evidence:turn.result?.evidence||[],prefix:sourcePrefix});
  else setAssistantMarkdown(item.querySelector('.assistant-message-text'),turn.answer,turn.result?.sources||[],sourcePrefix);
  bindMaterialReferences(item.querySelector('.assistant-message-text'),turn.result?.documents||[]);
  item.querySelector('[data-operation-usage]')?.remove();
  if(turn.usage&&!trainingOnlyTurn(turn)){const u=turn.usage,line=document.createElement('p');line.dataset.operationUsage='';line.className='assistant-muted';line.textContent=`本次输入 ${Number(u.input||0).toLocaleString()} / 输出 ${Number(u.output||0).toLocaleString()} Token · ${u.estimate===null?'模型单价未配置':`估算 ¥${Number(u.estimate||0).toFixed(4)}（非账单）`}${u.unknown?' · '+Number(u.unknown)+'次请求用量待核':''}`;item.querySelector('.assistant-message-text').after(line);}
  const result=turn.result,stats=result?.statistics;
  for(const a of [result?.action,...(result?.additionalActions||[])].filter(a=>a?.operation==='consultation_preparation')){
    if(document.querySelector(`[data-preparation-card="${CSS.escape(a.id)}"]`)){syncPreparationCard(a);continue;}
    const section=document.createElement('div');section.innerHTML=preparationCardHtml(a);const card=section.firstElementChild;item.append(card);updatePreparationCard(card,a);
  }
  const supplement=document.createElement('div');supplement.className='assistant-message-evidence';
  supplement.innerHTML=`<div class="assistant-execution-label">${escape(assistantExecutionLabel(turn))}${turn.dataset_changed?' · 数据库已更新，旧条件和引用已重置':''}</div>
    ${renderAnswerQuality(result?.answer_quality)}
    ${result?.mode==='consultation'&&result.sections?.some(s=>s.segments?.length)?'<details class="assistant-tool-trace"><summary>完整薪资统计与限制</summary><div class="assistant-consultation-salary-details"></div></details>':''}
    ${(result?.tasks||[]).map(collectionTaskCard).join('')}${result?.task?.id?collectionTaskCard(result.task):''}${result?.action&&!result.action.operation&&result.mode!=='workspace'?collectionActionCard(result.action):''}${(result?.additionalActions||[]).filter(a=>!a.operation).map(collectionActionCard).join('')}${result?.logs?`<details class="assistant-collection-logs"><summary>最近运行日志（已脱敏）</summary><pre>${escape(result.logs)}</pre></details>`:''}
    ${turn.task?`<details class="assistant-tool-trace"><summary data-assistant-task-summary>任务：${escape(assistantTaskStatus(turn))}</summary><p>${escape((Array.isArray(turn.task.plan)?turn.task.plan:[]).join(' → '))}</p>${(Array.isArray(turn.task.pending_questions)?turn.task.pending_questions:[]).map(q=>`<p>${escape(q)}</p>`).join('')}</details>`:''}
    ${turn.warning?`<p class="assistant-warning">${escape(turn.warning)}</p>`:''}
    ${result?.raw_evidence?`<details class="assistant-tool-trace"><summary>原始岗位查询与核验</summary><p>${escape({query_failed:'原始库查询失败',no_candidates:'本次标题召回未找到候选',unverified:'已找到候选，尚未做模型核验',verification_failed:'候选模型核验未通过',insufficient:'没有通过本轮核验的目标岗位',verified:'本轮模型核验已完成'}[result.raw_evidence.status]||'待核验')} · 标题命中 ${Number(result.raw_evidence.total_title_hits)||0} 条 · 选样 ${Number(result.raw_evidence.sampled)||0} 条 · 通过方向核验 ${Number(result.raw_evidence.accepted)||0} 条</p></details>`:''}
    ${turn.trace?.length?`<details class="assistant-tool-trace"><summary>本轮执行了 ${turn.trace.length} 步工具</summary><ol>${turn.trace.map(t=>`<li><span>${escape(toolNames[t.tool]||t.tool)}</span> · ${escape({preflight:'系统预检',model:'模型调用',fallback:'本地兜底',local:'本地规则',consultation:'本轮只读查询'}[t.origin]||'本地工具')}${t.status==='failed'?'':` · ${Number(t.rows)||0} 条`} · ${['ready','completed'].includes(t.status)?'完成':t.status==='skipped'?'无需执行':t.status==='failed'?(t.phase==='validation'?'参数校验失败（未查数）':t.phase==='retry_guard'?'已拦截重复失败调用':'执行失败'):'需要补充信息'}${t.message?`<p>${escape(t.message)}${t.failure_code?`（${escape(t.failure_code)}）`:''}${t.resolved?' · 已通过有效范围查询恢复':''}</p>`:''}</li>`).join('')}</ol></details>`:''}
    ${result?.salary_benchmark?.segments?.length?`<div class="table-scroll"><table class="insight-table"><thead><tr><th>城市／方向</th><th>原始月薪样本</th><th>月薪样本统计</th><th>年包样本</th></tr></thead><tbody>${result.salary_benchmark.segments.map(s=>`<tr><td>${escape(s.city)}／${escape(s.role)}</td><td>${s.groups.month.count}</td><td>${escape(salarySampleSummary(s.groups.month,{format:n=>k(n/1000)}))}</td><td>${s.groups.year.count}</td></tr>`).join('')}</tbody></table></div>`:''}
    ${result?.data_quality?`<details><summary>数据准入 ${escape(result.data_quality.version||'未启用')}</summary><p>总记录 ${result.data_quality.total??'—'} · 检索准入 ${result.data_quality.retrieval_admitted??'—'} · 薪资准入 ${result.data_quality.salary_admitted??'—'}</p><p>${escape(JSON.stringify(result.data_quality.reasons||{}))}</p><p>${escape(result.data_quality.notice)}</p></details>`:''}
    ${result?.salary_benchmark?`<details class="assistant-salary-benchmark"><summary>原始薪资与薪数（分单位，不折算）</summary>${Object.entries(result.salary_benchmark.groups).filter(([,g])=>g.count).map(([unit,g])=>`<p>${escape({day:'日薪',hour:'时薪',month:'月薪',year:'年薪／年包'}[unit])}：${g.count}条；${escape(salarySampleSummary(g,{includeQuotes:true}))}${unit==='month'?`；薪数：${escape(Object.entries(g.pay_months_distribution).map(([p,n])=>`${p} ${n}条`).join('、'))}`:''}</p>`).join('')}</details>`:''}
    ${result?.interview_statistics?`<p class="assistant-muted">牛客面经：岗位相关 ${Number(result.interview_statistics.matched_posts||0)} 篇 · 去重完整题频样本 ${Number(result.interview_statistics.eligible_posts||0)} 篇${result.interview_statistics.partial?' 部分材料读取不完整。':''}</p>`:''}
    ${stats?`<p>${result.mode==='compare'?'对比岗位有效薪资':'有效月薪样本（排除日/时薪折算）'} ${stats.valid_salary_rows} 条；招聘月薪中位数 <strong>${k(stats.median_salary_k)}</strong>，P25–P75 为 ${k(stats.p25_salary_k)} — ${k(stats.p75_salary_k)}。</p>`:''}
    ${result?.comparisons?.length?`<div class="table-scroll assistant-role-comparison"><table class="insight-table"><thead><tr><th>岗位方向</th><th>岗位 / 有效薪资</th><th>月薪中位数</th><th>25%–75%</th></tr></thead><tbody>${result.comparisons.map(g=>`<tr><td>${escape(g.role)}</td><td>${g.matched_jobs} / ${g.statistics.valid_salary_rows}</td><td>${k(g.statistics.median_salary_k)}</td><td>${k(g.statistics.p25_salary_k)} — ${k(g.statistics.p75_salary_k)}</td></tr>`).join('')}</tbody></table></div>${result.comparable_strata?.length?`<details><summary>同条件分组对比</summary>${result.comparable_strata.map(s=>`<p>${escape(s.conditions)}<br>${s.groups.map(g=>`${escape(g.role)}：${k(g.median_salary_k)}（${g.valid_salary_rows}条）`).join('；')}</p>`).join('')}</details>`:''}<p class="assistant-muted">${escape(result.notice)}</p>`:''}
    ${result?.frequent_skills?.length?`<div class="assistant-tags">${result.frequent_skills.slice(0,8).map(s=>`<span>${escape(s.name)} <small>${s.count}条</small></span>`).join('')}</div>`:''}
    ${result?.mode==='match'?`<p>简历明确提及：${escape(result.resume_skills?.join('、')||'未识别到当前岗位词表的明确技能')}</p>`:''}
    ${result?.resume_profile?`<p class="assistant-muted">简历画像：${escape([result.resume_profile.education,result.resume_profile.student?'在校生':'',result.resume_profile.graduation_year?`${result.resume_profile.graduation_year}届`:'',result.resume_profile.employment_preference==='实习'?'求职实习':''].filter(Boolean).join(' · '))}</p>`:''}
    ${result?.sources?.length?`<details class="assistant-source-list" ${result.mode==='compare'?'open':''}><summary>${result.sources.some(s=>s.source_type==='interview')?`查看 JD ${result.sources.filter(s=>s.source_type!=='interview').length} 条 / 面经 ${result.sources.filter(s=>s.source_type==='interview').length} 篇证据`:`查看 ${result.sources.length} 条岗位证据`}</summary><div class="assistant-jobs">${result.sources.map((s,sourceIndex)=>{
      if(s.source_type==='interview'){
        const publication=s.created_at&&Number.isFinite(Date.parse(s.created_at))?new Date(s.created_at).toLocaleDateString('zh-CN'):'时间未知';
        const type={reported_interview:'网友自述面经',reference_article:'经验参考文章',unverified_context:'上下文待核实'}[s.evidence_type]||'面经资料';
        const metrics=['views','likes','favorites','comments'].map((key,i)=>`${['浏览','赞','收藏','评论'][i]} ${s.metrics?.[key]==null?'未知':Number(s.metrics[key]).toLocaleString('zh-CN')}`).join(' · ');
        return `<article class="assistant-job assistant-interview-source" id="${sourceAnchorId(sourcePrefix,sourceIndex)}" tabindex="-1"><div class="assistant-job-head"><div><small>面经证据 [${sourceIndex+1}]</small><h3>${escape(s.title)}</h3><p>牛客 · ${escape(publication)} · ${escape(type)}</p></div></div><div class="assistant-job-facts"><span>${s.content_status==='detail'?'完整正文':'搜索摘要'}</span><span>${s.role_relevance==='topic_match'?'技术主题检索':s.role_relevance==='title_match'?'标题岗位相关':'正文关联，待核对方向'}</span></div><blockquote>${escape(s.quote)}</blockquote><p class="assistant-muted">${escape(metrics)}${s.influence?.score!=null?` · 时效影响力 ${Number(s.influence.score).toFixed(2)}`:''}</p>${s.url?`<a href="${escape(s.url)}" data-job-source-url="${escape(s.url)}" data-job-source-title="${escape(s.title)}" rel="noopener noreferrer">牛客原帖 ↗</a>`:''}</article>`;
      }
      const position=(turn.selection||[]).find(p=>p.key===s.key)?.position;
      const salaryLabel=s.salary_raw||(/日\/时薪/.test(s.salary_basis||'')?'日/时薪（原始报价缺失，不展示月薪折算）':k(s.salary_k));
      const fitNote=s.fit?`<p class="assistant-muted">${escape(s.fit.label)} · ${escape([...(s.fit.reasons||[]),...(s.fit.checks||[])].join('；'))}</p>`:'';
      return renderJobSource(s,{index:sourceIndex,anchor:sourceAnchorId(sourcePrefix,sourceIndex),position,salaryLabel,fitNote});
    }).join('')}</div></details>`:''}
    ${result?.plan?.length&&turn.trace.at(-1)?.tool!=='compare_jobs'?`<details open><summary>准备方向</summary><ol>${result.plan.map(p=>`<li>${escape(p.action)} <small>${p.evidence_jobs}条目标岗位提及</small></li>`).join('')}</ol></details>`:''}`;
  const salaryDetails=supplement.querySelector('.assistant-consultation-salary-details');
  if(salaryDetails)setAssistantMarkdown(salaryDetails,result.sections.filter(s=>s.segments?.length).flatMap(s=>s.segments.map(segment=>`### ${segment.stage==='internship'?'实习岗位':'正式岗位'}\n\n${segment.text}`)).join('\n\n'));
  // Keep the report foremost. Logs, statistics, sources and task traces remain
  // available under one closed disclosure; pending confirmations stay visible.
  if(turn.blocks?.some(block=>['chart','metrics','salary_chart'].includes(block.type))){
    // Chart answers already expose values through labels and keyboard tooltips.
    // Keep actionable warnings, without a second data/evidence disclosure.
    for(const child of [...supplement.children])if(child.matches('.assistant-warning,.assistant-collection-task,.assistant-collection-action,[data-action-state="pending"],[data-action-state="executing"]'))item.append(child);
  }else if(!trainingOnlyTurn(turn)&&(result?.mode!=='workspace'||turn.trace?.length)){collapseAssistantEvidence(supplement,turn);item.append(supplement);}
  const prompt=messagePrompts.get(item);
  if(!nested&&!trainingOnlyTurn(turn))addMessageActions(item,{role:'assistant',text:turn.answer,notify:notice,...(prompt?{onRetry:()=>refillPrompt(prompt.message,prompt.hasAttachment)}:{})});
  controls();
  item.addEventListener('click',event=>{
    const link=event.target.closest?.('.assistant-citation');if(!link||!item.contains(link)||link.dataset.jobSourceUrl)return;
    const target=item.querySelector(link.getAttribute('href'));if(!target)return;
    event.preventDefault();for(let parent=target.parentElement;parent&&parent!==item;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
    target.scrollIntoView({behavior:'smooth',block:'nearest'});target.focus({preventScroll:true});
  });
  renderConditions(turn);careerWorkspace?.observeTurn(turn,item,replay);foldAssistantProcess(item,turn);scrollToLatest();
}
async function submit(edit=null){
  if(busy||uploading||switching||messageEdit&&edit!==messageEdit)return;
  if(profileEditContext&&!edit)return submitProfileEdit();
  const sentAttachments=edit?attachmentMetadata(messagePrompts.get(edit.item)?.attachments):pendingAttachments.map(a=>({...a}));
  const form=document.querySelector('#assistantForm'),pendingResume=edit?null:resumePending,message=edit?edit.editor.value.trim():form.elements.message.value.trim()||(pendingResume!==null?'请根据这份简历匹配岗位，并给出准备方向。':sentAttachments.some(a=>a.kind!=='image')?'请查看我刚上传的资料。':sentAttachments.length?'请识别并解释图片中的内容。':'');if(!message)return;
  const body={message,conversationId:conversationId||undefined};
  if(sentAttachments.length)body.attachments=attachmentMetadata(sentAttachments);
  if(sentAttachments.length)body.filename=sentAttachments.map(a=>a.name).join('、').slice(0,240);
  if(edit?.item.dataset.turnId){
    if(context?.message_editing!==true){edit.editor.showError('后台尚未加载原位编辑，请重启后台后再发送。');return;}
    body.editTurnId=edit.item.dataset.turnId;body.expectedSessionUpdated=conversationRevision;
  }
  if(pendingResume!==null)body.resume=pendingResume;
   // Archive IDs carry attachment evidence; user instructions stay unchanged.
  document.querySelector('.assistant-welcome')?.remove();document.querySelector('.assistant-chat-shell').classList.remove('assistant-is-empty');
  const user=edit?.item||bubble('user',message,{editable:true,prompt:message,hasAttachment:sentAttachments.length>0,attachments:sentAttachments});
  const originalPrompt=edit?messagePrompts.get(user):null,originalText=edit?user.querySelector('.assistant-message-text').textContent:null;
  const displayEditedMessage=(text,prompt)=>{
    user.querySelector('.assistant-message-text').textContent=text;
    messagePrompts.set(user,prompt);
    addMessageActions(user,{role:'user',text,notify:notice,onEdit:()=>beginMessageEdit(user,prompt.message,prompt.hasAttachment)});
  };
  const pending=bubble('assistant','正在处理这一轮任务…');pending.classList.add('assistant-pending');
  pending.querySelector('.assistant-message-actions')?.remove();
  messagePrompts.set(pending,{message,hasAttachment:sentAttachments.length>0});
  const live=createLiveAssistantRun(pending,{labels:toolNames,renderMarkdown:setAssistantMarkdown,onUpdate:()=>scrollToLatest()});
  streamController=new AbortController();busy=true;controls();
  // Replace the visible branch immediately, keeping its DOM for failure/stop rollback.
  if(edit){
    for(const row of edit.following){row.item.classList.add('hidden');row.item.inert=true;}
    user.after(pending);
    displayEditedMessage(message,{message,hasAttachment:edit.hasAttachment,attachments:sentAttachments});edit.editor.setSubmitted(true);controls();
  }
  scrollToLatest(true);
  if(!edit){form.elements.message.value='';pendingAttachments=[];syncAttachments();renderAttachment();rememberDraft();}resizeComposer();document.querySelector('#assistantNotice').textContent=modelConfigured?'正在理解需求并规划所需工具':'正在检查模型配置';
  try{const turn=await requestChat(body,event=>{live.event(event);if(event.type==='preparation_card'){let section=pending.querySelector('[data-live-preparation]');if(!section){section=document.createElement('div');section.dataset.livePreparation='';pending.append(section);}if(!section.querySelector(`[data-preparation-card="${CSS.escape(event.action.id)}"]`)){section.insertAdjacentHTML('beforeend',preparationCardHtml(event.action));for(const b of section.querySelectorAll('button'))b.disabled=true;}}},streamController.signal);const previous=conversationId;conversationId=turn.conversationId;conversationRevision=turn.session?.updated||0;saveActive();drafts.delete(previous);
    if(turn.turnId)user.dataset.turnId=turn.turnId;
    if(edit){
      for(const row of edit.following)row.item.remove();edit.following=[];
      user.querySelector('.assistant-message-text').textContent=message;
      messagePrompts.set(user,{message,hasAttachment:edit.hasAttachment,attachments:sentAttachments});
      addMessageActions(user,{role:'user',text:message,notify:notice,onEdit:()=>beginMessageEdit(user,message,edit.hasAttachment)});
      endMessageEdit(false);
    }
    await live.complete(turn.answer,streamController.signal);
    renderTurn(pending,turn);
    if(turn.session){sessions=[turn.session,...sessions.filter(s=>s.id!==turn.session.id)];renderSessions();conversationTitle();}
    else document.querySelector('#assistantHistoryNotice').textContent='本轮服务未保存历史，请检查服务版本。';
    if(turn.result?.action&&turn.result.mode!=='workspace')await syncActionCards();document.querySelector('#assistantNotice').textContent=turn.assistant_flow_version>=4?'回答完成':'回答完成 · 后台需要更新';}
  catch(error){live.stop();const errorText=`本轮未完成：${error.message}。请先核对任务状态再重新提问，不会自动重复调用模型或执行工具。`;
    if(edit&&messageEdit===edit){pending.remove();for(const row of edit.following){row.item.classList.toggle('hidden',row.hidden);row.item.inert=row.inert;}displayEditedMessage(originalText,originalPrompt);edit.editor.setSubmitted(false);edit.editor.showError(errorText+' 修改内容已保留。');}
    else{setAssistantMarkdown(pending.querySelector('.assistant-message-text'),errorText);addMessageActions(pending,{role:'assistant',text:errorText,notify:notice,onRetry:()=>restoreSubmittedDraft(message,sentAttachments)});}
    document.querySelector('#assistantNotice').textContent='本轮已停止或失败，请先核对任务状态。';}
  finally{streamController=null;if(body.resume)body.resume='';pending.classList.remove('assistant-pending');busy=false;controls();resizeComposer();if(edit&&messageEdit===edit){edit.editor.focus();edit.item.scrollIntoView({block:'nearest'});}else form.elements.message.focus();}
}
export async function loadJobAssistant(){
  if(!initialized){
    initialized=true;welcome();
    installPreparationCards({root:document.querySelector('#assistantMessages'),request,getSession:()=>conversationId,isBusy:()=>busy||switching||uploading||!!messageEdit,notify:notice,onUpdate:syncPreparationCard});
    let continuationBusy=false,continuationWarning='';
    setInterval(async()=>{
      if(continuationBusy||busy||switching||uploading||messageEdit||document.hidden||!conversationId)return;
      const id=conversationId;continuationBusy=true;
      try{const state=await request('/api/assistant/continuation?conversationId='+encodeURIComponent(id));if(id!==conversationId||busy||switching||messageEdit)return;for(const a of state.preparations||[])syncPreparationCard(a);for(const turn of state.automaticTurns||[]){if(document.querySelector(`[data-answer-turn-id="${CSS.escape(turn.turnId)}"]`))continue;renderTurn(bubble('assistant',''),turn);conversationRevision=turn.session?.updated||conversationRevision;notice('岗位数据准备完成，已继续回答原问题。');}if(state.warning&&continuationWarning!==id+state.warning){continuationWarning=id+state.warning;notice(state.warning);}if(state.ready&&!state.managed&&!document.querySelector('#assistantMessage').value.trim()){document.querySelector('#assistantMessage').value='继续回答原问题';await submit();}}catch{}finally{continuationBusy=false;}
    },7000);
    careerWorkspace=installCareerWorkspace({request,onSession:meta=>{if(meta?.id===conversationId){conversationRevision=meta.updated;sessions=[meta,...sessions.filter(s=>s.id!==meta.id)];renderSessions();}},getSession:()=>conversationId,sendPrompt:message=>{if(profileEditContext){notice('请先发送画像修改或退出画像编辑，再发起其他任务。');return;}if(busy||switching||uploading)return;document.querySelector('#assistantMessage').value=message;submit();},onReceipt:turn=>{conversationRevision=turn.session?.updated||conversationRevision;if(!careerWorkspace.applyTrainingReceipt(turn)){const item=bubble('assistant','');renderTurn(item,turn);}if(turn.session){sessions=[turn.session,...sessions.filter(s=>s.id!==turn.session.id)];renderSessions();conversationTitle();}}});
    document.addEventListener('career-open-task',event=>careerWorkspace.openCollection(event.detail?.id));
    document.addEventListener('career-chat-prompt',event=>{if(profileEditContext){notice('请先发送画像修改或退出画像编辑。');return;}document.querySelector('#assistantMessage').value=event.detail.message;resizeComposer();document.querySelector('#assistantMessage').focus();});
    document.addEventListener('career-profile-edit',event=>stageProfileEdit(event.detail));
    document.addEventListener('career-profile-deleted',event=>{
      const id=event.detail.profileId;
      for(const draft of drafts.values())if(draft.profileEditContext?.profileId===id)draft.profileEditContext=null;
      if(profileEditContext?.profileId===id){profileEditContext=null;renderProfileEditContext();rememberDraft();resizeComposer();}
    });
    const stop=document.createElement('button');stop.type='button';stop.id='assistantStop';stop.className='secondary assistant-stop';stop.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';stop.setAttribute('aria-label','停止回答');stop.hidden=true;stop.title='停止本轮回答；不会撤销已经提交的任务，请核对任务状态';stop.addEventListener('click',()=>{streamController?.abort();stop.disabled=true;});document.querySelector('#assistantSubmit').before(stop);
    document.querySelector('#assistantScrollLatest').addEventListener('click',()=>scrollToLatest(true));
    document.querySelector('.assistant-chat-stage').addEventListener('scroll',()=>{const stage=document.querySelector('.assistant-chat-stage');followLatest=stage.scrollHeight-stage.scrollTop-stage.clientHeight<160;updateScrollButton();},{passive:true});
    setInterval(expireActionCards,15000);
    document.querySelector('#assistantMessages').addEventListener('click',event=>{
      const task=event.target.closest('[data-career-collection]');if(task){careerWorkspace.openCollection(task.dataset.careerCollection);return;}
      const action=event.target.closest('[data-collection-action]'),query=event.target.closest('[data-collection-query]');
      if(action)collectionAction(action.dataset.collectionAction,action.dataset.decision);
      else if(query&&!busy&&!switching&&!uploading){document.querySelector('#assistantMessage').value=`查询采集任务 ${query.dataset.collectionQuery} 的最新进度`;submit();}
    });
    document.querySelectorAll('.sidebar .nav-item').forEach(link=>{link.title=link.textContent.trim();});
    historyOpen(!matchMedia('(max-width:900px)').matches);
    installHistoryResize(historyOpen);
    document.querySelector('#assistantHistoryToggle').addEventListener('click',()=>{const open=document.querySelector('#assistantHistoryToggle').getAttribute('aria-expanded')==='true';historyOpen(!open);if(!open)document.querySelector('#assistantSessionSearch').focus();});
    const closeHistory=()=>{historyOpen(false);document.querySelector('#assistantHistoryToggle').focus();};
    document.querySelector('#assistantHistoryClose').addEventListener('click',closeHistory);
    document.querySelector('#assistantHistoryBackdrop').addEventListener('click',closeHistory);
    matchMedia('(max-width:900px)').addEventListener('change',event=>historyOpen(!event.matches));
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector('dialog[open]')){if(messageEdit){event.preventDefault();if(!busy&&!uploading&&!switching)endMessageEdit();}else closeHistory();}});
    document.querySelector('#assistantSessionSearch').addEventListener('input',renderSessions);
    document.querySelector('#assistantSessionList').addEventListener('click',event=>{const menu=event.target.closest('[data-session-menu]'),row=event.target.closest('[data-session]');if(menu)openSessionDialog(menu.dataset.sessionMenu);else if(row)selectConversation(row.dataset.session);});
    document.querySelector('#assistantSessionDialogClose').addEventListener('click',()=>document.querySelector('#assistantSessionDialog').close());
    document.querySelector('#assistantSessionForm').addEventListener('submit',event=>{event.preventDefault();sessionAction('rename');});
    document.querySelector('#assistantSessionDelete').addEventListener('click',()=>sessionAction('delete'));
    const modelForm=document.querySelector('#assistantModelForm'),form=document.querySelector('#assistantForm');
    const modelDialog=document.querySelector('#assistantModelDialog'),modelOpen=document.querySelector('#assistantModelOpen');
    installMaterialPanel({request,baseUrl:()=>serviceBase,anchor:modelOpen,workspaceHost:careerWorkspace});
    modelOpen.addEventListener('click',()=>{if(!modelDialog.open)modelDialog.showModal();});
    document.querySelectorAll('[data-close-assistant-model]').forEach(button=>button.addEventListener('click',()=>modelDialog.close()));
    modelDialog.addEventListener('close',()=>{modelForm.elements.apiKey.value='';modelOpen.focus();});
    modelDialog.addEventListener('click',e=>{if(e.target!==modelDialog)return;const rect=modelDialog.getBoundingClientRect();if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)modelDialog.close();});
    modelForm.elements.provider.addEventListener('change',()=>{modelForm.elements.model.value=modelForm.elements.provider.value==='deepseek'?'deepseek-flash':'';});
    modelForm.addEventListener('submit',async e=>{
      e.preventDefault();const button=document.querySelector('#assistantModelSave'),notice=document.querySelector('#assistantModelNotice');
      const body={provider:modelForm.elements.provider.value,model:modelForm.elements.model.value,apiKey:modelForm.elements.apiKey.value};modelForm.elements.apiKey.value='';button.disabled=true;
      try{const model=await request('/api/assistant/model',body);renderModel(model);notice.textContent=`${model.provider} · ${model.model} 已加密保存，尚未验证真实调用。`;}
      catch(error){notice.textContent=`保存失败：${error.message}`;}finally{body.apiKey='';button.disabled=false;}
    });
    form.addEventListener('submit',e=>{e.preventDefault();submit();});
    form.elements.message.addEventListener('input',resizeComposer);
    form.elements.message.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();submit();}});
    document.querySelector('#assistantClear').addEventListener('click',newConversation);
    document.querySelector('#assistantAttach').addEventListener('click',()=>document.querySelector('#assistantResumeFile').click());
    document.querySelector('#assistantResumeFile').addEventListener('change',async e=>{try{await uploadFiles([...e.target.files]);}finally{e.target.value='';}});
    form.addEventListener('paste',e=>{const files=[...e.clipboardData.files].filter(f=>f.type.startsWith('image/'));if(files.length){e.preventDefault();uploadFiles(files);}});
    form.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();});
    form.addEventListener('drop',e=>{if(!e.dataTransfer.files.length)return;e.preventDefault();uploadFiles([...e.dataTransfer.files]);});
    document.querySelectorAll('[data-assistant-example]').forEach(button=>button.addEventListener('click',()=>{
      form.elements.message.value=button.textContent.trim();resizeComposer();form.elements.message.focus();
      if(button.dataset.assistantExample==='matching')document.querySelector('#assistantResumeFile').click();
    }));
  }
  try{await refreshSessions();if(!conversationId){const saved=savedActive();if(saved&&sessions.some(s=>s.id===saved))await selectConversation(saved);}}
  catch(error){document.querySelector('#assistantHistoryNotice').textContent=`历史记录暂不可用：${error.message}`;}
  const info=document.querySelector('#assistantContext');
  try{context=await request('/api/assistant/context?summary=1');info.textContent=(context.index_deferred?`岗位库 ${context.candidate_rows} 条 · 索引待加载`:context.knowledge?`岗位库 ${context.candidate_rows} 条 · 可检索 ${context.indexed_jobs} 条`:`${context.role} · ${context.indexed_jobs} 条岗位`)+(context.interview_knowledge?.available===false?' · 面经库暂不可用':context.interview_knowledge?` · 面经 ${Number(context.interview_knowledge.posts||0)} 篇`:'');renderModel(context.model);}
  catch(error){info.textContent=`证据库暂不可用：${error.message}。现有采集不受影响。`;try{renderModel(await request('/api/assistant/model'));}catch{}}
  if(context&&!(context.assistant_flow_version>=4)){info.textContent='【后端待重启：多城市任务与数据准入尚未生效】'+info.textContent;notice('源码已更新，后端仍为旧版；请重启主控制台与兼容助手后再试。');}
}
