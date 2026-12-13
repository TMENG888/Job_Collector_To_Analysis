import {classifierMetricsHtml} from './classifier-metrics.js';
import {renderJobSource} from './assistant-job-source.js?v=20261206-recommended-panel';
import {installJobDeletion} from './job-deletion.js';
import {renderInsightWorkspace} from './insight-dashboard.js?v=20261113-version-bound-top50';
import {matchingJobCard,filterMatchingJobs,skillDictionaryHtml} from './resume-matching.js?v=20261124-keywords';
import {coverageRankedJobs} from './resume-coverage.js?v=20261124-keywords';
import {profileConfirmationHtml} from './profile-confirmation.js?v=20261126-confirm';
import {trainingArtifactForAction,trainingJobId,trainingOnlyTurn,isTrainingAction,trainingProgressText,trainingPhase,trainingResumeLabel} from './workspace-training-card.js?v=20261211-training-recovery';
import {foldAssistantProcess} from './assistant-live-run.js?v=20261211-visible-task-cards';
import {mountJobSourceBrowser} from './job-source-browser.js?v=20261209-interview-citations';
import {mountCollectionReadiness} from './collection-readiness.js?v=20261204-readiness';
import {mountProfilePanel} from './profile-panel.js?v=20261210-profile-delete';

const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statusName={pending:'待确认',executing:'结果待核对',submitted:'已提交',expired:'已过期',preparing:'准备中',drafting:'生成规范',retrieving:'选取样本',labeling:'标注中',training:'训练中',matching:'匹配中',profiling:'解析画像',reviewing:'核验中',running:'分析中',queued:'排队中',completed:'已完成',failed:'失败',cancelled:'已取消',cancelling:'正在停止',paused:'已暂停',partial:'部分完成',needs_samples:'样本不足',interrupted:'已中断',rejected:'未通过验收',empty:'尚无报告',unavailable:'暂不可用'};
Object.assign(statusName,{preparing_data:'准备查询数据',classifying:'岗位分类中',data_failed:'数据准备失败'});
Object.assign(statusName,{pending_confirmation:'待确认',editing:'待调整',superseded:'已被新草稿替代',saved:'已保存'});
Object.assign(statusName,{needs_validation:'等待数据准备',awaiting_confirmation:'待确认继续训练'});
const done=new Set(['completed','failed','data_failed','cancelled','interrupted','rejected','empty','unavailable','paused','partial','ready','needs_samples','needs_validation','awaiting_confirmation']);
const usage=u=>u?`<p class="cw-usage">输入 ${Number(u.input||0).toLocaleString()} / 输出 ${Number(u.output||0).toLocaleString()} Token${u.estimate!=null?` · 估算 ¥${Number(u.estimate).toFixed(4)}（非账单）`:''}${u.unknown?' · 部分用量待核对':''}</p>`:'';
export function evidenceGaps(turn){
  const r=turn.result;if(!r||r.mode==='workspace')return [];
  const gaps=[],roles=turn.filters?.roles||turn.discussion_context?.roles||r.scope?.roles||[],role=roles.length===1?roles[0]:null;
  if(turn.trace?.some(t=>t.status==='failed'&&t.failure_code==='TOOL_UNKNOWN_SCOPE'))gaps.push({title:'当前范围缺少可用岗位索引',message:'查询没有进入查数阶段，不能把失败当作零岗位。',options:role?[{label:'准备岗位分类器',prompt:`训练${role}分类器`}]:[{label:'查看可用分类器',prompt:'查看可用分类器'}]});
  if(r.status==='ready'&&r.scope?.matched_jobs===0)gaps.push({title:'当前条件下没有目标岗位证据',message:'保留本轮条件，可以检查来源质量或补充采集。',options:[{label:'检查质量',prompt:'查看数据质量报告'},...(role?[{label:'补充采集',prompt:`采集${role}岗位`}]:[])]});
  const n=r.interview_statistics?.eligible_posts;if(Number.isFinite(n)&&n<5)gaps.push({title:'同岗位面经样本不足',message:`当前只有 ${n} 篇可用材料，不能据此给出行业高频题排名。`,options:[{label:'查看采集任务',prompt:'查看采集任务列表'}]});
  return gaps;
}

export function workspaceResultHtml(result){
  if(!result)return '';
  // Historical replies may contain an empty status card duplicating a training action.
  const trainingRoles=[result.action,...(result.additionalActions||[])].filter(a=>a?.operation==='training').map(a=>a.role);
  if(trainingRoles.length&&result.gaps?.length)result={...result,gaps:result.gaps.filter(g=>!(g.code==='classifier_missing'&&!g.message&&!g.options?.length&&trainingRoles.some(role=>g.title===`${role} · 待准备训练`)))};
  if(result.action?.operation==='consultation_preparation')return (result.additionalActions||[]).filter(a=>a.operation!=='consultation_preparation').map(action=>workspaceResultHtml({mode:'workspace',action})).join('');
  if(result.additionalActions?.length)return workspaceResultHtml({...result,additionalActions:[]})+result.additionalActions.filter(a=>a.operation).map(action=>workspaceResultHtml({mode:'workspace',action})).join('');
  const action=result.action?.operation?result.action:null;
  if(action?.operation==='profile_update')return profileConfirmationHtml(action);
  return `${action?`<section class="cw-action" data-workspace-action-card="${escape(action.id)}" data-workspace-operation="${escape(action.operation)}"><div class="cw-card-heading"><strong>${escape(action.title)}</strong><span data-workspace-action-status>${escape(statusName[action.status]||action.status)}</span></div><p>${escape(action.message)}</p><div class="cw-inline-actions" data-workspace-decisions ${action.status==='pending'?'':'hidden'}><button type="button" class="primary" data-workspace-action="${escape(action.id)}" data-decision="confirm">确认执行</button><button type="button" class="ghost" data-workspace-action="${escape(action.id)}" data-decision="cancel">取消</button></div>${action.receipt?`<p data-workspace-receipt aria-live="polite">${escape(action.receipt.message)}</p>`:''}</section>`:''}
    ${(result.gaps||[]).map(g=>`<section class="cw-gap" ${action?.operation==='training'&&['classifier_missing','training_samples_insufficient'].includes(g.code)?`data-training-gap="${escape(action.id)}"`:''}><strong>${escape(g.title)}</strong>${g.message?`<p>${escape(g.message)}</p>`:''}<div class="cw-inline-actions">${(g.options||[]).map(o=>`<button type="button" class="ghost" data-workspace-prompt="${escape(o.prompt)}">${escape(o.label)}</button>`).join('')}</div></section>`).join('')}
    ${result.artifact?`<button type="button" class="cw-result-link" data-workspace-artifact="${escape(result.artifact.id)}"><span>${escape(result.artifact.title)}</span><span>查看结果 ↗</span></button>`:''}${['discovery','sources','readiness'].includes(result.open)?`<button type="button" class="cw-result-link" data-workspace-utility="${escape(result.open)}">${result.open==='readiness'?'查看待核实数据':result.open==='discovery'?'查看岗位方向':'查看数据明细'} ↗</button>`:''}`;
}

export function installCareerWorkspace({request,getSession,sendPrompt,onReceipt,onSession=()=>{}}){
  const $=s=>document.querySelector(s),panel=$('#careerResultPanel'),body=$('#careerResultBody'),strip=$('#careerTaskStrip');
  let session='',generation=0,status=null,polling=false,selection=null,dispose=null,returnFocus=null,actionBusy=false,panelRequest=0;
  let tabs=[],activeTab='';
  let profilePanel=null;
  const deletedJobs=new Set();
  function removeDeletedCards(){
    for(const node of body.querySelectorAll('[data-job-delete-key]'))if(deletedJobs.has(node.dataset.jobDeleteKey)){
      const card=node.closest('.cw-recommended-job');if(card)card.innerHTML='<p class="cw-job-deleted" role="status">岗位已删除，不再参与分析和推荐。</p>';
    }
  }
  installJobDeletion({body,request,onDeleted:key=>{
    deletedJobs.add(key);removeDeletedCards();
    for(const tab of tabs)if(tab.view.type==='evidence'){
      const holder=document.createElement('div');holder.innerHTML=tab.view.html;
      for(const node of holder.querySelectorAll('[data-job-delete-key]'))if(node.dataset.jobDeleteKey===key)node.closest('.cw-recommended-job')?.remove();
      tab.view.html=holder.innerHTML;
    }
    void refresh();
  }});
  const trainingActions=new Map();
  function rememberTraining(action,replay=false){
    const observed=trainingActions.get(action.id),current=status?.actions?.find(a=>a.id===action.id);
    const known=current?{...current,jobId:trainingJobId(current)||trainingJobId(observed)}:observed;
    const next=replay&&known?known:{...action,jobId:trainingJobId(action)||trainingJobId(known)};
    trainingActions.set(action.id,next);
    if(!replay)status={...status,actions:[...(status?.actions||[]).filter(a=>a.id!==action.id),next]};
    return next;
  }
  function trainingOwner(action){
    const preparation=[...document.querySelectorAll('.assistant-message [data-preparation-card]')].find(el=>trainingJobId(action)&&el.dataset.trainingJobId===trainingJobId(action));
    if(preparation)return preparation;
    const owner=[...document.querySelectorAll('[data-training-owner]')].find(el=>el.dataset.trainingOwner===action.id||trainingJobId(action)&&el.dataset.trainingJobId===trainingJobId(action));
    if(owner)return owner;
    // Consultation replies can embed an action alongside evidence and gaps.
    // Adopt that original card instead of rendering the receipt as another card.
    const card=[...document.querySelectorAll('.assistant-message [data-workspace-action-card]')].find(el=>el.dataset.workspaceActionCard===action.id);
    if(!card)return null;
    const root=document.createElement('section');root.className='cw-inline-training';root.dataset.trainingOwner=action.id;root.dataset.workspaceOperation='training';
    if(trainingJobId(action))root.dataset.trainingJobId=trainingJobId(action);
    root.innerHTML='<div data-training-main></div><div data-training-confirmation aria-live="polite"></div>';
    card.before(root);root.querySelector('[data-training-main]').append(card);return root;
  }
  function trainingEvent(owner,turn){
    const item=owner.closest('.assistant-message');if(!item)return;
    const wasOpen=item.querySelector('.assistant-live-run')?.open||false;
    foldAssistantProcess(item,turn);
    const process=item.querySelector('.assistant-live-run');
    process.open=wasOpen;
    let list=process.querySelector('[data-training-events]');
    if(!list){list=document.createElement('ol');list.dataset.trainingEvents='';list.className='assistant-live-tools';process.append(list);}
    const a=turn.result.action,key=turn.turnId||`${a.id}:${a.status}`;
    if([...list.children].some(el=>el.dataset.eventKey===key))return;
    const event=document.createElement('li');event.dataset.eventKey=key;event.dataset.state=a.status==='failed'?'failed':'completed';
    event.textContent=`${a.title||'训练操作'} · ${statusName[a.status]||a.status}：${a.receipt?.message||a.message||''}`;
    if(turn.usage){const u=turn.usage;event.textContent+=`（输入 ${Number(u.input||0)} / 输出 ${Number(u.output||0)} Token${u.estimate!=null?` · 估算 ¥${Number(u.estimate).toFixed(4)}`:''}）`;}
    for(const t of turn.trace||[]){const p=document.createElement('p');p.textContent=[t.tool,t.status,t.message].filter(Boolean).join(' · ');event.append(p);}
    list.append(event);process.hidden=false;
  }
  function syncTrainingOwners(){
    for(const card of document.querySelectorAll('.assistant-message [data-preparation-card]')){
      const artifact=(status?.artifacts||[]).find(a=>a.kind==='training'&&card.dataset.trainingJobId&&a.jobId===card.dataset.trainingJobId);
      const main=card.querySelector('[data-preparation-training-progress]');if(!main)continue;
      main.hidden=!artifact;
      if(!artifact)continue;
      const task=main.querySelector('[data-workspace-task]');
      if(task?.dataset.workspaceTask===artifact.id)patchTask(task,artifact);else main.innerHTML=taskHtml(artifact);
      main.querySelector('[data-task-controls]').hidden=true;
      // A training subtask can finish before the parent consultation resumes.
      // Keep that distinction visible even against an older backend.
      if(['paused','training'].includes(card.dataset.status)&&card.dataset.preparationStage==='training'&&artifact.status==='completed'){
        card.querySelector('[data-preparation-message]').textContent='关联训练已完成，原咨询尚待继续。';
        card.querySelector('[data-preparation-status]').textContent='待继续分析';
      }
    }
    for(const a of status?.actions||[])if(isTrainingAction(a))trainingActions.set(a.id,{...a,jobId:trainingJobId(a)||trainingJobId(trainingActions.get(a.id))});
    for(const owner of document.querySelectorAll('[data-training-owner]')){
      const a=trainingActions.get(owner.dataset.trainingOwner);if(!a)continue;
      for(const gap of document.querySelectorAll('[data-training-gap]'))if(gap.dataset.trainingGap===a.id)gap.hidden=['cancelled','expired','submitted'].includes(a.status);
      const jobId=trainingJobId(a)||owner.dataset.trainingJobId;if(jobId)owner.dataset.trainingJobId=jobId;
      const artifact=trainingArtifactForAction({...a,jobId},status?.artifacts||[]);
      const main=owner.querySelector('[data-training-main]');
      if(artifact){
        const task=main.querySelector('[data-workspace-task]');
        if(task?.dataset.workspaceTask===artifact.id)patchTask(task,artifact);else main.innerHTML=taskHtml(artifact);
        owner.querySelector('[data-training-refresh-error]')?.remove();
      }else if(main.querySelector('[data-workspace-task]')){
        main.querySelector('.cw-task-message').textContent='暂时无法读取关联训练任务，请稍后刷新。';
        main.querySelectorAll('[data-cw-task-control]').forEach(b=>b.disabled=true);
      }else{
        let html=workspaceResultHtml({action:a});
        if(a.status==='failed'&&a.retryable)html=html.replace('</section>',`<button type="button" class="ghost" data-workspace-action="${escape(a.id)}" data-decision="retry">重试启动</button></section>`);
        if(main.dataset.rendered!==html){main.innerHTML=html;main.dataset.rendered=html;}
      }
      const controls=owner.querySelector('[data-training-confirmation]');
      // Chat cards are summaries; task controls and their confirmations live in details.
      controls.replaceChildren();
    }
  }
  const workspace=panel.closest('.assistant-workspace'),resizeKey='career-result-width-ratio-v1';
  let panelRatio=.5,dragPointer=null,dragStartWidth=0,dragLastX=0,closeMotion=null,expandMotion=null,panelExpanded=false,splitRatio=.5;
  try{const saved=Number(localStorage.getItem(resizeKey));if(saved>0&&saved<1)panelRatio=saved;}catch{}
  const splitter=document.createElement('div');splitter.className='cw-panel-splitter';splitter.tabIndex=0;splitter.hidden=true;splitter.setAttribute('role','separator');splitter.setAttribute('aria-orientation','vertical');splitter.setAttribute('aria-label','调整对话与结果面板宽度，最窄时继续向右可关闭');splitter.setAttribute('aria-controls','careerResultPanel');splitter.title='拖动调整宽度；最窄时继续向右拖动可收起；双击恢复默认';workspace.append(splitter);
  const historyVisible=()=>getComputedStyle(workspace.querySelector('.assistant-history')).display!=='none';
  const expandFraction=()=>historyVisible() ? .4 : 1/3;
  function panelBounds(){const history=workspace.querySelector('.assistant-history');const historyWidth=historyVisible()?history.getBoundingClientRect().width:0;const available=workspace.clientWidth-historyWidth;return {available,min:360,max:Math.max(360,Math.min(available-100,workspace.clientWidth*(1-expandFraction())))};}
  function layoutPanel(width){if(closeMotion||expandMotion||workspace.classList.contains('cw-history-closing'))return;if(panelExpanded){splitter.hidden=true;return;}const wide=matchMedia('(min-width:1101px)').matches&&!panel.hidden;splitter.hidden=!wide;if(!wide){workspace.style.removeProperty('--cw-panel-width');return;}const bounds=panelBounds(),value=Math.round(Math.max(bounds.min,Math.min(bounds.max,width??bounds.available*panelRatio)));workspace.style.setProperty('--cw-panel-width',value+'px');splitter.setAttribute('aria-valuemin',String(bounds.min));splitter.setAttribute('aria-valuemax',String(bounds.max));splitter.setAttribute('aria-valuenow',String(value));splitter.setAttribute('aria-valuetext',`结果面板宽度 ${value} 像素`);return value;}
  function rememberWidth(width){panelRatio=width/panelBounds().available;try{localStorage.setItem(resizeKey,String(panelRatio));}catch{}}
  splitter.addEventListener('pointerdown',e=>{if(e.button!==0||closeMotion||expandMotion||panelExpanded||workspace.classList.contains('cw-history-closing'))return;e.preventDefault();dragLastX=e.clientX;dragStartWidth=panel.getBoundingClientRect().width;dragPointer=e.pointerId;splitter.setPointerCapture(e.pointerId);workspace.classList.add('cw-resizing');});
  splitter.addEventListener('pointermove',e=>{if(e.pointerId!==dragPointer)return;const rect=workspace.getBoundingClientRect(),movingLeft=e.clientX<dragLastX;dragLastX=e.clientX;const requested=rect.right-e.clientX;if(requested<panelBounds().min-16){close({animate:true,restoreWidth:dragStartWidth});return;}if(movingLeft&&e.clientX-rect.left<rect.width*expandFraction()-16){expandPanel(dragStartWidth);return;}const width=layoutPanel(requested);panelRatio=width/panelBounds().available;});
  const finishResize=()=>{if(dragPointer===null)return;const pointer=dragPointer;dragPointer=null;if(splitter.hasPointerCapture(pointer))splitter.releasePointerCapture(pointer);workspace.classList.remove('cw-resizing');rememberWidth(panel.getBoundingClientRect().width);window.dispatchEvent(new Event('resize'));};
  splitter.addEventListener('pointerup',finishResize);splitter.addEventListener('pointercancel',finishResize);splitter.addEventListener('lostpointercapture',finishResize);
  splitter.addEventListener('dblclick',()=>{if(closeMotion)return;panelRatio=.5;rememberWidth(layoutPanel());});
  splitter.addEventListener('keydown',e=>{if(closeMotion||expandMotion||panelExpanded||workspace.classList.contains('cw-history-closing'))return;const {min,max}=panelBounds(),current=panel.getBoundingClientRect().width;if(e.key==='ArrowRight'&&current<=min+1){e.preventDefault();close({animate:true});return;}if(e.key==='ArrowLeft'&&current>=max-1){e.preventDefault();expandPanel(current);return;}const width=e.key==='ArrowLeft'?current+24:e.key==='ArrowRight'?current-24:e.key==='Home'?min:e.key==='End'?max:null;if(width===null)return;e.preventDefault();rememberWidth(layoutPanel(width));});
  new ResizeObserver(()=>layoutPanel()).observe(workspace);new MutationObserver(()=>layoutPanel()).observe(workspace,{attributes:true,attributeFilter:['class']});
  window.addEventListener('resize',()=>layoutPanel());
  const tabbar=document.createElement('div');tabbar.className='cw-tabs';tabbar.setAttribute('role','tablist');tabbar.setAttribute('aria-label','会话结果标签页');panel.querySelector('.cw-panel-heading').prepend(tabbar);body.setAttribute('role','tabpanel');
  const expandButton=document.createElement('button');expandButton.type='button';expandButton.className='ghost cw-panel-expand';expandButton.textContent='铺满';expandButton.setAttribute('aria-label','铺满右侧面板');expandButton.setAttribute('aria-pressed','false');$('#careerPanelClose').before(expandButton);
  const leftPanes=[workspace.querySelector('.assistant-history'),workspace.querySelector('.assistant-chat-shell')];
  function cancelExpansion(){const old=expandMotion;expandMotion=null;old?.animations.forEach(a=>a.cancel());for(const [el,width,minWidth] of old?.styles||[]){el.style.width=width;el.style.minWidth=minWidth;}workspace.classList.remove('cw-panel-expanding');}
  function restoreSplit({focus=true}={}){if(!panelExpanded&&!expandMotion)return;cancelExpansion();panelExpanded=false;workspace.classList.remove('cw-panel-expanded');panelRatio=splitRatio;leftPanes[0].inert=workspace.classList.contains('assistant-history-collapsed');leftPanes[1].inert=false;expandButton.textContent='铺满';expandButton.setAttribute('aria-label','铺满右侧面板');expandButton.setAttribute('aria-pressed','false');layoutPanel();window.dispatchEvent(new Event('resize'));if(focus)expandButton.focus();}
  function expandPanel(restoreWidth=panel.getBoundingClientRect().width){
    if(panel.hidden||panelExpanded||expandMotion||closeMotion||workspace.classList.contains('cw-history-closing'))return;
    finishResize();splitRatio=restoreWidth/panelBounds().available;rememberWidth(restoreWidth);splitter.hidden=true;
    expandButton.textContent='恢复分栏';expandButton.setAttribute('aria-label','恢复聊天与结果分栏');expandButton.setAttribute('aria-pressed','true');
    const visible=leftPanes.filter(el=>getComputedStyle(el).display!=='none');for(const el of leftPanes)el.inert=true;
    const finish=()=>{panelExpanded=true;workspace.classList.add('cw-panel-expanded');cancelExpansion();expandButton.focus();window.dispatchEvent(new Event('resize'));};
    if(matchMedia('(prefers-reduced-motion: reduce)').matches||!matchMedia('(min-width:1101px)').matches){finish();return;}
    const columns=getComputedStyle(workspace).gridTemplateColumns.split(' ').map(Number.parseFloat),target=columns.map((_,i)=>i===columns.length-1?workspace.clientWidth:0),styles=visible.map(el=>[el,el.style.width,el.style.minWidth]);
    for(const el of visible){const width=el.getBoundingClientRect().width;el.style.width=width+'px';el.style.minWidth=width+'px';}
    workspace.classList.add('cw-panel-expanding');
    const timing={duration:240,easing:'cubic-bezier(.22,1,.36,1)',fill:'forwards'},grid=workspace.animate([{gridTemplateColumns:columns.map(v=>v+'px').join(' ')},{gridTemplateColumns:target.map(v=>v+'px').join(' ')}],timing);
    const animations=[grid,...visible.map(el=>el.animate([{transform:'translateX(0)'},{transform:'translateX(-100%)'}],timing))];
    const operation={animations,styles};expandMotion=operation;grid.finished.then(()=>{if(expandMotion===operation)finish();},()=>{});
  }
  expandButton.onclick=()=>panelExpanded||expandMotion?restoreSplit():expandPanel();
  panel.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented&&(panelExpanded||expandMotion)){event.preventDefault();restoreSplit();}});
  const tabKey=s=>[s.type,s.id||'',s.kind||''].join(':');
  function saveTab(){const t=tabs.find(t=>t.key===activeTab);if(!t||!selection)return;if(selection.type==='evidence')selection.html=body.innerHTML;t.scroll=body.scrollTop;t.filters=[...body.querySelectorAll('.cw-job-filters input,.cw-job-filters select,[data-cw-unknown]')].map(el=>({name:el.getAttributeNames().find(n=>n.startsWith('data-cw-')),value:el.value,checked:el.checked}));}
  function restoreTab(){const t=tabs.find(t=>t.key===activeTab);if(!t)return;for(const f of t.filters||[]){const el=body.querySelector(`[${f.name}]`);if(el){el.value=f.value;if(el.type==='checkbox')el.checked=f.checked;}}if(t.filters?.length)body.querySelector('.cw-job-filters input')?.dispatchEvent(new Event('input',{bubbles:true}));body.scrollTop=t.scroll||0;}
  function renderTabs(){
    tabbar.innerHTML=tabs.map((t,i)=>`<div class="cw-tab ${t.key===activeTab?'is-active':''}" role="presentation"><button type="button" role="tab" id="cw-tab-${i}" aria-controls="careerResultBody" aria-selected="${t.key===activeTab}" tabindex="${t.key===activeTab?0:-1}" data-cw-tab="${escape(t.key)}" title="${escape(t.title)}">${escape(t.title)}</button>${tabs.length===1||t.view.type==='status'?'':`<button type="button" class="cw-tab-close" data-cw-tab-close="${escape(t.key)}" aria-label="关闭标签：${escape(t.title)}">×</button>`}</div>`).join('');
    const selected=tabbar.querySelector('[aria-selected="true"]');if(selected){body.setAttribute('aria-labelledby',selected.id);selected.scrollIntoView({block:'nearest',inline:'nearest'});}
  }
  function beginView(view,title){saveTab();panelRequest++;disposeResult();selection=view;activeTab=tabKey(view);let tab=tabs.find(t=>t.key===activeTab);if(!tab){tab={key:activeTab,title,view};tabs.push(tab);}else{tab.title=title;tab.view=view;}open(title);renderTabs();body.replaceChildren();body.scrollTop=0;return panelRequest;}
  async function activateTab(key){const t=tabs.find(t=>t.key===key);if(!t)return;const s=t.view;if(s.type==='materials')showMaterials(s.element);else if(s.type==='profiles')showProfiles();else if(s.type==='status')await showStatus();else if(s.type==='artifact')await showArtifact(s.id,s.kind);else if(s.type==='collection')openCollectionView(s.id,t.title);else if(s.type==='readiness')showUtility('readiness');else if(s.type==='sources')showUtility('sources');else if(s.type==='web'){showJobSource(s.url,t.title,s.id);}else if(s.type==='evidence'){beginView(s,t.title);body.innerHTML=s.html;removeDeletedCards();restoreTab();}}
  function showProfiles(profileId='',version=''){
    beginView({type:'profiles'},'求职画像');
    if(!session){body.innerHTML='<div class="cw-empty"><h3>请先打开或开始一段会话</h3><p>画像保存后，可以在这里查看、切换和调整。</p></div>';return;}
    profilePanel=mountProfilePanel(body,{request,conversationId:session,profileId,version,onReceipt,onSelected:r=>onSession(r.session),onEdit:detail=>{
      document.dispatchEvent(new CustomEvent('career-profile-edit',{detail}));
      if(detail.accepted&&matchMedia('(max-width:1100px)').matches){close();$('#assistantMessage').focus();}
    }});
    dispose=()=>{profilePanel?.dispose();profilePanel=null;};
  }
  function showJobSource(url,title,id=url){const view={type:'web',id,url};beginView(view,title||'岗位网页');dispose=mountJobSourceBrowser(body,{url,title,onNavigate:next=>{view.url=next;}});}
  async function closeTab(key){const i=tabs.findIndex(t=>t.key===key);if(i<0)return;const current=key===activeTab;tabs.splice(i,1);if(!current){renderTabs();return;}activeTab='';selection=null;if(tabs.length)await activateTab(tabs[Math.max(0,i-1)].key);else close();}
  function renderConfirmation(){
    const task=selection?.type==='artifact'&&status?.artifacts?.find(a=>a.id===selection.id&&a.kind==='training');
    if(task){
      const related=[...trainingActions.values()].filter(a=>a.operation!=='training'&&trainingJobId(a)===task.jobId&&['pending','executing','failed'].includes(a.status));
      let area=body.querySelector('.cw-task-confirmation');
      if(!related.length){area?.remove();body.querySelectorAll('[data-cw-task-control]').forEach(b=>b.disabled=actionBusy);return;}
      if(!area){area=document.createElement('div');area.className='cw-task-confirmation';area.setAttribute('aria-live','polite');body.append(area);}
      const html=related.map(action=>workspaceResultHtml({action})).join('');
      if(area.dataset.rendered!==html){area.innerHTML=html;area.dataset.rendered=html;}
      body.querySelectorAll('[data-cw-task-control]').forEach(b=>b.disabled=actionBusy||related.some(a=>['pending','executing'].includes(a.status)));
      return;
    }
    const result=tabs.find(t=>t.key===activeTab)?.confirmation;if(!result)return;
    const action=status?.actions?.find(a=>a.id===result.action?.id)||result.action;let area=body.querySelector('.cw-task-confirmation');if(!area){area=document.createElement('div');area.className='cw-task-confirmation';body.append(area);}const html=workspaceResultHtml({...result,action});if(area.innerHTML!==html)area.innerHTML=html;
  }
  function openTrainingConfirmation(action,replay){
    if(replay||action.operation==='training'||action.status!=='pending')return;
    const task=trainingArtifactForAction(action,status?.artifacts||[]);if(!task)return;
    if(selection?.type==='artifact'&&selection.id===task.id&&!panel.hidden)renderConfirmation();else void showArtifact(task.id);
  }
  function showMaterials(element){
    beginView({type:'materials',element},'资料库');body.classList.add('cw-material-body');body.append(element);
    dispose=()=>{element.remove();body.classList.remove('cw-material-body');};
  }
  function disposeResult(){dispose?.();dispose=null;document.dispatchEvent(new CustomEvent('career-result-dispose'));}
  function cancelPanelClose(){const motion=closeMotion;closeMotion=null;motion?.cancel();panel.inert=false;panel.style.removeProperty('width');panel.style.removeProperty('min-width');workspace.classList.remove('cw-panel-closing');}
  function close({animate=false,restoreWidth}={}){
    if(panel.hidden||closeMotion)return;
    restoreSplit({focus:false});
    finishResize();if(restoreWidth)rememberWidth(restoreWidth);saveTab();panelRequest++;disposeResult();selection=null;
    $('#careerResultsToggle').setAttribute('aria-expanded','false');
    const finish=()=>{panel.hidden=true;workspace.classList.remove('cw-panel-open');cancelPanelClose();layoutPanel();returnFocus?.isConnected&&returnFocus.focus();window.dispatchEvent(new Event('resize'));};
    if(!animate||matchMedia('(prefers-reduced-motion: reduce)').matches||!matchMedia('(min-width:1101px)').matches){finish();return;}
    // Hold the content width while its grid track slides off the right edge.
    // Dispose first so a native browser surface cannot float above the animation.
    const columns=getComputedStyle(workspace).gridTemplateColumns.split(' ').map(Number.parseFloat),last=columns.length-1;
    const start=columns.map(v=>v+'px').join(' '),width=panel.getBoundingClientRect().width;
    columns[last-1]+=columns[last];columns[last]=0;
    panel.style.width=width+'px';panel.style.minWidth=width+'px';panel.inert=true;splitter.hidden=true;workspace.classList.add('cw-panel-closing');
    const motion=workspace.animate([{gridTemplateColumns:start},{gridTemplateColumns:columns.map(v=>v+'px').join(' ')}],{duration:220,easing:'cubic-bezier(.22,1,.36,1)',fill:'forwards'});
    closeMotion=motion;motion.finished.then(()=>{if(closeMotion===motion)finish();},()=>{});
  }
  function open(title){cancelPanelClose();returnFocus=panel.hidden?document.activeElement:returnFocus;panel.hidden=false;$('.assistant-workspace').classList.add('cw-panel-open');layoutPanel();$('#careerResultTitle').textContent=title;$('#careerResultsToggle').setAttribute('aria-expanded','true');if(matchMedia('(max-width:1100px)').matches){panel.focus();$('#careerPanelClose').focus();}}
  function error(text){body.innerHTML=`<div class="cw-empty" role="alert"><h3>暂时无法读取</h3><p>${escape(text)}</p><button type="button" class="ghost" data-cw-retry>重新读取</button></div>`;}
  function taskHtml(a,{detail=false}={}){
    const run=a.run||a,p=run.progress,trainingProgress=a.kind==='training'?trainingProgressText(a):null,progress=trainingProgress?.percent??(p?.total>0?Math.min(100,Math.round((p.done||0)/p.total*100)):null);
    const resumeLabel=trainingResumeLabel(a.status);
    const control=a.kind==='training'&&detail&&!run.eligible?done.has(a.status)?resumeLabel?`<button type="button" class="ghost" data-cw-task-control="resume_training" data-cw-artifact-id="${escape(a.id)}">${resumeLabel}</button>`:'':`<button type="button" class="ghost" data-cw-task-control="cancel_training" data-cw-artifact-id="${escape(a.id)}">停止训练</button>`:a.kind==='matching'?['failed','interrupted','cancelled'].includes(a.status)?'<button class="ghost" data-workspace-prompt="继续简历匹配">从断点继续</button>':!done.has(a.status)?'<button class="ghost" data-workspace-prompt="停止简历匹配">停止匹配</button>':'':'';
    return `<article class="cw-task" data-workspace-task="${escape(a.id)}" data-task-status="${escape(a.status)}"><div class="cw-card-heading">${detail?'':`<strong>${escape(a.title)}</strong>`}<span class="cw-task-state">${escape(statusName[a.status]||a.status)}</span></div><p class="cw-task-message">${escape(a.message||'')}</p><progress class="cw-task-progress" ${progress==null?'hidden':''} value="${progress??0}" max="100" aria-label="任务进度 ${progress??0}%"></progress><small class="cw-task-progress-count" ${progress==null?'hidden':''}>${escape(trainingProgress?.text||`${Number(p?.done||0)} / ${Number(p?.total||0)}`)}</small><p class="cw-task-stale cw-usage" ${a.stale?'':'hidden'}>数据或分类器版本已更新，当前报告需重新分析。</p>${detail&&a.kind==='training'?trainingFacts(a):''}<div class="cw-task-metrics">${detail&&a.kind==='training'&&(run.metrics||['completed','rejected','preparing_data','classifying','data_failed'].includes(a.status))?classifierMetricsHtml(run.metrics):''}</div><div class="cw-task-usage">${usage(run.operationUsage||run.labelUsage||run.usage)}</div><div class="cw-inline-actions" data-task-controls>${detail?'':`<button type="button" class="ghost" data-workspace-artifact="${escape(a.id)}">${a.kind==='training'?'查看详情':'查看结果'}</button>`}${a.kind==='matching'?`<button type="button" class="ghost" data-workspace-profile="${escape(a.id)}">人才画像</button>`:''}${control}</div></article>`;
  }
  // Polling updates owned fields without remounting the panel, tabs or controls.
  function patchTask(card,a,detail=false){
    const template=document.createElement('template');template.innerHTML=taskHtml(a,{detail});const next=template.content.firstElementChild;
    const text=(target,value)=>{if(target.textContent!==value)target.textContent=value;};
    const attrs=(target,source)=>{for(const name of target.getAttributeNames())if(!source.hasAttribute(name))target.removeAttribute(name);for(const name of source.getAttributeNames())if(target.getAttribute(name)!==source.getAttribute(name))target.setAttribute(name,source.getAttribute(name));};
    attrs(card,next);
    for(const selector of ['.cw-card-heading strong','.cw-task-state','.cw-task-message','.cw-task-progress-count','.cw-task-stale','.cw-detail-facts dd']){
      const old=card.querySelectorAll(selector);next.querySelectorAll(selector).forEach((node,i)=>{if(old[i]){attrs(old[i],node);text(old[i],node.textContent);}});
    }
    attrs(card.querySelector('.cw-task-progress'),next.querySelector('.cw-task-progress'));
    for(const node of next.querySelectorAll('[data-stage]')){const old=card.querySelector(`[data-stage="${node.dataset.stage}"]`);if(old){attrs(old,node);[...node.children].forEach((child,i)=>text(old.children[i],child.textContent));}}
    const metrics=card.querySelector('.cw-task-metrics'),newMetrics=next.querySelector('.cw-task-metrics');if(metrics.innerHTML!==newMetrics.innerHTML)metrics.innerHTML=newMetrics.innerHTML;
    const oldUsage=card.querySelector('.cw-task-usage'),newUsage=next.querySelector('.cw-task-usage');
    if(oldUsage.firstElementChild&&newUsage.firstElementChild)text(oldUsage.firstElementChild,newUsage.firstElementChild.textContent);else if(oldUsage.innerHTML!==newUsage.innerHTML)oldUsage.innerHTML=newUsage.innerHTML;
    const controls=card.querySelector('[data-task-controls]'),newControls=next.querySelector('[data-task-controls]'),comparable=controls.cloneNode(true);comparable.querySelectorAll('button').forEach(b=>b.removeAttribute('disabled'));if(comparable.innerHTML!==newControls.innerHTML)controls.innerHTML=newControls.innerHTML;
  }
  function trainingFacts(a){
    const r=a.run||{},phase=trainingPhase(a);
    const stages=[['drafting','生成标注规范'],['retrieving','抽取训练样本'],['labeling','Qwen 标注'],['training','训练与评测'],['publication','准备岗位数据']];
    const index=['preparing_data','classifying','data_failed','completed'].includes(a.status)&&r.eligible?4:a.status==='rejected'?3:Math.max(-1,stages.findIndex(([key])=>key===phase));
    const time=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('zh-CN'):'—';
    return `<section class="cw-training-detail" aria-label="训练任务详情"><ol class="cw-stage-list">${stages.map(([key,title],i)=>{const complete=a.status==='awaiting_confirmation'&&i<2||i<index||i===4&&a.status==='completed'&&r.eligible;const current=i===index;return `<li data-stage="${key}" data-stage-state="${complete?'completed':current?a.status:'pending'}"><span class="cw-stage-dot" aria-hidden="true">${complete?'✓':i+1}</span><span>${title}</span><small>${complete?'已完成':current?(statusName[a.status]||a.status):'待执行'}</small></li>`;}).join('')}</ol><dl class="cw-detail-facts"><div><dt>候选数据</dt><dd>${Number(r.sourceRows||0).toLocaleString()} 条</dd></div><div><dt>计划标注</dt><dd>${Number(r.sampleCount||500)} 条</dd></div><div><dt>创建时间</dt><dd>${escape(time(r.createdAt))}</dd></div><div><dt>最近更新</dt><dd>${escape(time(r.updatedAt))}</dd></div></dl></section>`;
  }
  function syncActions(){
    syncTrainingOwners();
    for(const card of document.querySelectorAll('[data-workspace-action-card]')){
      if(card.closest('[data-training-owner]'))continue;
      const a=status?.actions?.find(a=>a.id===card.dataset.workspaceActionCard);if(!a)continue;
      if(a.operation==='training'&&card.dataset.workspaceOperation!=='training')card.dataset.workspaceOperation='training';
      if(a.operation==='training'&&a.receipt){
        const text=card.closest('.assistant-message')?.querySelector(':scope > .assistant-message-text');
        if(text&&text.textContent.trim()===a.message?.trim())text.hidden=true;
      }
      const trainingTask=a.operation==='training'?trainingArtifactForAction(a,status?.artifacts):null;
      if(trainingTask){
        card.classList.add('cw-inline-training');
        let task=card.querySelector('[data-workspace-task]');
        if(!task||task.dataset.workspaceTask!==trainingTask.id){card.innerHTML=taskHtml(trainingTask);task=card.querySelector('[data-workspace-task]');}
        else patchTask(task,trainingTask);
        card.querySelector('[data-training-refresh-error]')?.remove();
        continue;
      }
      // A previously linked task disappearing must not retain actionable stale controls.
      if(card.classList.contains('cw-inline-training')){
        card.querySelector('.cw-task-message').textContent='暂时无法读取关联训练任务，请稍后刷新。';
        card.querySelectorAll('[data-cw-task-control]').forEach(b=>b.disabled=true);continue;
      }
      card.querySelector('[data-workspace-action-status]').textContent=statusName[a.status]||a.status;
      if(a.operation==='training'&&a.status==='failed'&&a.retryable)card.querySelector('[data-workspace-action-status]').textContent='未启动';
      card.querySelector('[data-workspace-decisions]').hidden=a.status!=='pending';
      let receipt=card.querySelector('[data-workspace-receipt]');
      if(!receipt){receipt=document.createElement('p');receipt.dataset.workspaceReceipt='';receipt.setAttribute('aria-live','polite');card.append(receipt);}
      receipt.textContent=a.operation==='training'&&a.status==='submitted'?'已提交训练流程，正在读取当前阶段…':a.receipt?.message||'';receipt.hidden=!receipt.textContent;
      if(a.operation==='training'&&a.receipt)card.querySelector('.cw-card-heading + p').hidden=true;
      let retry=card.querySelector('[data-decision="retry"]');
      if(!retry){retry=document.createElement('button');retry.type='button';retry.className='ghost';retry.dataset.workspaceAction=a.id;retry.dataset.decision='retry';retry.textContent='重试启动';card.append(retry);}
      retry.hidden=!(a.status==='failed'&&a.retryable);
    }
    renderConfirmation();
  }
  function renderStatus(){
    const list=status?.artifacts||[],active=list.filter(a=>!done.has(a.status)),waiting=list.filter(a=>['needs_validation','needs_samples','awaiting_confirmation'].includes(a.status));
    strip.hidden=!list.length;const stripHtml=list.length?`<button type="button" data-workspace-status><span class="cw-status-dot ${active.length?'is-running':''}" aria-hidden="true"></span>${active.length?`${active.length} 个任务执行中`:waiting.length?`${waiting.length} 项任务待处理`:`${list.length} 项会话结果`}<span>查看</span></button>`:'';if(strip.dataset.rendered!==stripHtml){strip.innerHTML=stripHtml;strip.dataset.rendered=stripHtml;}
    $('#careerResultsCount').textContent=list.length||'';syncActions();
    if(selection?.type==='status'){
      let container=body.querySelector('[data-task-list]');if(!container){container=document.createElement('div');container.dataset.taskList='';body.replaceChildren(container);}
      if(!list.length){if(!container.querySelector('.cw-empty'))container.innerHTML='<div class="cw-empty"><h3>本会话还没有结果</h3></div>';}
      else{
        container.querySelector('.cw-empty')?.remove();const existing=new Map([...container.children].map(el=>[el.dataset.workspaceTask,el]));
        list.forEach((a,i)=>{let card=existing.get(a.id);if(card){patchTask(card,a);existing.delete(a.id);}else{const template=document.createElement('template');template.innerHTML=taskHtml(a);card=template.content.firstElementChild;}if(container.children[i]!==card)container.insertBefore(card,container.children[i]||null);});
        for(const card of existing.values())card.remove();
      }
      renderConfirmation();
    }
  }
  async function refresh(){
    if(polling||!session||document.hidden)return;const id=session,epoch=generation;polling=true;
    try{
      const next=await request('/api/assistant/workspace?conversationId='+encodeURIComponent(id));if(id!==session||epoch!==generation)return;
      const before=selection?.id&&status?.artifacts?.find(a=>a.id===selection.id);status=next;renderStatus();
      if(selection?.type==='profiles')void profilePanel?.refresh();
      const after=selection?.id&&status.artifacts.find(a=>a.id===selection.id);
      if(after&&selection?.type==='artifact'&&after.kind==='training'){
        const card=body.querySelector('[data-workspace-task]');if(card?.dataset.workspaceTask===after.id)patchTask(card,after,true);renderConfirmation();
      }else if(after&&before&&JSON.stringify([after.status,after.run?.updatedAt,after.snapshotKey])!==JSON.stringify([before.status,before.run?.updatedAt,before.snapshotKey]))await showArtifact(after.id,selection.kind,false);
    }catch(e){if(id===session){
      for(const card of document.querySelectorAll('.cw-inline-training')){let note=card.querySelector('[data-training-refresh-error]');if(!note){note=document.createElement('p');note.dataset.trainingRefreshError='';note.className='cw-usage';note.setAttribute('role','status');card.append(note);}note.textContent='进度暂未刷新，当前显示上次读取结果。';}
      if(selection?.type==='status'&&!body.querySelector('[data-workspace-task]'))error(e.message);
    }}
    finally{polling=false;}
  }
  async function showStatus(){beginView({type:'status'},'任务');await refresh();if(selection?.type==='status'){renderStatus();restoreTab();}}
  function openCollectionView(id,title='采集任务'){beginView({type:'collection',id},title);document.dispatchEvent(new CustomEvent('career-open-collection',{detail:{id,container:body}}));restoreTab();}
  function showUtility(kind){
    if(kind==='discovery'){document.dispatchEvent(new CustomEvent('career-open-discovery'));return;}
    if(kind==='readiness'){beginView({type:'readiness'},'待核实');dispose=mountCollectionReadiness(body,{request,openCollection:id=>openCollectionView(id)});return;}
    beginView({type:'sources'},'源数据明细');document.dispatchEvent(new CustomEvent('career-open-sources',{detail:{container:body}}));
  }
  function qualityHtml(r){
    const fields=(r.fields||[]).map(f=>`<tr><th scope="row">${escape(f.name)}</th><td>${Number(f.valid).toLocaleString()} / ${Number(f.total).toLocaleString()}</td><td>${f.rate==null?'—':(f.rate*100).toFixed(1)+'%'}</td></tr>`).join('');
    return `<div class="cw-quality"><div class="cw-summary"><div><span>检查岗位</span><b>${Number(r.total).toLocaleString()}</b></div><div><span>有质量提示</span><b>${Number(r.problemJobs).toLocaleString()}</b></div><div><span>薪资可用</span><b>${Number(r.usable?.salary||0).toLocaleString()}</b></div></div><h3>字段完整性</h3><div class="table-scroll"><table><thead><tr><th>字段</th><th>有效 / 总数</th><th>完整率</th></tr></thead><tbody>${fields}</tbody></table></div><h3>问题分布</h3>${(r.issues||[]).map(i=>`<div class="cw-quality-issue"><span>${escape(i.name)}</span><strong>${Number(i.count).toLocaleString()}</strong></div>`).join('')}<details><summary>问题样例与处理依据</summary>${(r.samples||[]).slice(0,80).map(s=>`<article class="cw-quality-sample"><strong>${escape(s.title||s.jobId)}</strong><p>${escape(s.platform)} · ${escape(s.field||s.type)}</p><p>${escape(s.raw||s.original||'未提供')} → ${escape(s.normalized||s.result||'待核查')}</p><p>${escape(s.handling||s.action||s.treatment||'')}</p></article>`).join('')}</details><details><summary>报告依据</summary><p>检查时间 ${escape(r.createdAt)} · 规则 ${escape(r.version)} · 数据版本 ${escape(r.revision)}</p>${Object.entries(r.provenance||{}).filter(([k])=>/Policy$/.test(k)).map(([,v])=>`<p>${escape(v)}</p>`).join('')}</details></div>`;
  }
  function profileHtml(memory){
    const p=memory?.profile;if(!p)return '<div class="cw-empty"><h3>画像仍在生成</h3></div>';
    return `<section class="cw-profile"><div class="cw-card-heading"><h3>${escape(p.target_role||'人才画像')}</h3><span>v${memory.profileRevision}</span></div><p>${escape(p.summary)}</p>${[['skills','技能'],['projects','项目经历'],['business_experience','业务经验']].map(([key,title])=>`<h3>${title}</h3>${(p[key]||[]).map(s=>`<article><strong>${escape(s.name)}</strong>${s.responsibility?`<p>${escape(s.responsibility)}</p>`:''}<blockquote>${escape(s.evidence)}</blockquote></article>`).join('')||'<p>资料中未明确提供</p>'}`).join('')}${p.unknowns?.length?`<h3>待补充证据</h3><ul>${p.unknowns.map(v=>`<li>${escape(v)}</li>`).join('')}</ul>`:''}<button type="button" class="ghost" data-cw-supplement>在对话中调整画像</button></section>`;
  }
  async function showArtifact(id,kind,focus=true){
    const collection=status?.artifacts?.find(a=>a.id===id&&a.kind==='collection');if(collection){openCollectionView(collection.taskId,collection.title+' · 采集');return;}
    if(!session)return;const epoch=generation,current=session,token=beginView({type:'artifact',id,kind},kind==='profile'?'人才画像':status?.artifacts?.find(a=>a.id===id)?.title||'任务结果');body.innerHTML='<div class="cw-empty" role="status">正在读取结果…</div>';
    try{
      const data=await request('/api/assistant/workspace/artifact',{conversationId:session,id,kind});if(epoch!==generation||token!==panelRequest||current!==session)return;
      const a=data.item;
      if(a.kind==='quality')body.innerHTML=qualityHtml(data.report);
      else if(a.kind==='classifiers')body.innerHTML=`<div class="cw-classifiers">${data.roles.map(r=>`<article class="cw-task"><div class="cw-card-heading"><strong>${escape(r.role)}</strong><span>可用</span></div>${classifierMetricsHtml(r.metrics)}<div class="cw-inline-actions"><button type="button" class="ghost" data-workspace-prompt="生成${escape(r.role)}岗位洞察">生成洞察</button><button type="button" class="ghost" data-workspace-prompt="删除${escape(r.role)}分类器">删除</button></div></article>`).join('')||'<p>暂无可用分类器</p>'}</div>`;
      else if(a.kind==='analysis'){const root=document.createElement('div');body.replaceChildren(root);dispose=renderInsightWorkspace(root,data.report,{drawProvinceMap:provinces=>document.dispatchEvent(new CustomEvent('career-draw-provinces',{detail:{provinces}}))});}
      else if(a.kind==='matching'){
        if(kind==='profile')body.innerHTML=profileHtml(data.memory);
        else if(!data.result)body.innerHTML=taskHtml(a,{detail:true})+profileHtml(data.memory);
        else renderMatches(data.result,data.memory);
      }else body.innerHTML=taskHtml(a,{detail:true});
      renderConfirmation();syncActions();
      restoreTab();
      if(focus&&matchMedia('(max-width:1100px)').matches)$('#careerPanelClose').focus();
    }catch(e){if(epoch===generation&&token===panelRequest)error(e.message);}
  }
  function renderMatches(result,memory){
    body.innerHTML=`<div class="cw-match-head"><p>${escape(result.run?.role||memory?.profile?.target_role)} · 画像 v${memory?.profileRevision||1}</p><button type="button" class="ghost" data-workspace-profile="${escape(selection.id)}">查看人才画像</button></div>${skillDictionaryHtml(result.dictionary)}<div class="cw-inline-actions"><button type="button" class="ghost" ${result.version==='resume-bm25-skills-v1'?'hidden':''} data-cw-assess>核验当前前10条</button></div><div class="cw-job-filters"><label>搜索<input data-cw-search type="search" placeholder="公司或岗位"></label><label>学历门槛<select data-cw-education><option value="all">不限</option><option value="2">大专及以下</option><option value="3">本科及以下</option><option value="4">硕士及以下</option><option value="5">博士及以下</option></select></label><label>经验门槛<select data-cw-experience><option value="all">不限</option><option value="0">应届／无需经验</option><option value="1">不超过1年</option><option value="3">不超过3年</option><option value="5">不超过5年</option></select></label><label>地区<select data-cw-city><option value="all">全部地区</option>${[...new Set((result.jobs||[]).map(j=>j.city).filter(Boolean))].map(v=>`<option>${escape(v)}</option>`).join('')}</select></label></div><label class="rm-checkbox"><input type="checkbox" data-cw-unknown checked>保留条件未注明</label><p data-cw-match-count></p><div data-cw-jobs></div><button type="button" class="ghost" data-cw-more hidden>加载更多</button>${usage(result.usage)}`;
    let limit=10,assessmentKeys=[];const render=()=>{const jobs=filterMatchingJobs(coverageRankedJobs(result.jobs||[],result.coverage),{education:$('[data-cw-education]').value,experience:$('[data-cw-experience]').value,city:$('[data-cw-city]').value,search:$('[data-cw-search]').value,keepUnknown:$('[data-cw-unknown]').checked});assessmentKeys=jobs.slice(0,10).map(j=>j.key);$('[data-cw-assess]').disabled=!assessmentKeys.length;$('[data-cw-match-count]').textContent=`${jobs.length} 个岗位`;$('[data-cw-jobs]').innerHTML=jobs.slice(0,limit).map((j,i)=>matchingJobCard(j,result.reviews?.[j.key],result.coverage?.[j.key],i+1)).join('')||'<p>没有符合条件的岗位</p>';$('[data-cw-more]').hidden=limit>=jobs.length;};
    body.querySelectorAll('input,select').forEach(el=>el.addEventListener('input',()=>{limit=10;render();}));$('[data-cw-more]').onclick=()=>{limit+=10;render();};$('[data-cw-assess]').onclick=async event=>{const button=event.currentTarget,id=session;button.disabled=true;try{const turn=await request('/api/assistant/workspace/prepare',{conversationId:id,keys:assessmentKeys});if(id===session){if(matchMedia('(max-width:1100px)').matches)close();onReceipt(turn);await refresh();}}catch(e){if(id===session){const note=document.createElement('p');note.setAttribute('role','alert');note.textContent=e.message;button.after(note);}}finally{button.disabled=false;}};render();
  }
  async function decide(button){
    if(actionBusy)return;actionBusy=true;const id=session;const card=button.closest('[data-workspace-action-card]');card.setAttribute('aria-busy','true');const label=button.textContent;button.textContent='处理中…';card.querySelectorAll('button').forEach(b=>b.disabled=true);
    try{const turn=await request('/api/assistant/workspace/action',{conversationId:id,actionId:button.dataset.workspaceAction,decision:button.dataset.decision});if(id===session){onReceipt(turn);await refresh();if(button.dataset.decision==='adjust'){const input=$('#assistantMessage');if(input){input.value='调整这次画像修改：';input.focus();}}}}
    catch(e){if(id===session){const note=document.createElement('p');note.setAttribute('role','alert');note.textContent=e.message;card.append(note);await refresh();}}
    finally{actionBusy=false;card.removeAttribute('aria-busy');button.textContent=label;card.querySelectorAll('button').forEach(b=>b.disabled=false);syncTrainingOwners();renderConfirmation();}
  }
  async function prepareTaskControl(button){
    if(actionBusy)return;actionBusy=true;button.disabled=true;const id=session,token=panelRequest;
    const feedback=button.closest('[data-training-owner]')||button.closest('[data-workspace-task]');
    feedback?.querySelector('[data-training-control-error]')?.remove();
    try{
      if(!status?.capabilities?.taskControls){
        const a=status?.artifacts?.find(a=>a.id===button.dataset.cwArtifactId&&a.kind==='training');
        if(!a||status.artifacts.filter(x=>x.kind==='training'&&x.role===a.role).length!==1)throw Error('请重启后台以启用指定任务操作；本次未执行');
        sendPrompt(`${button.dataset.cwTaskControl==='resume_training'?'继续':'停止'}${a.role}分类器训练`);return;
      }
      const turn=await request('/api/assistant/workspace/prepare',{conversationId:id,operation:button.dataset.cwTaskControl,artifactId:button.dataset.cwArtifactId});
      // Older servers omit jobId on proposals; the button still targets an exact artifact.
      if(isTrainingAction(turn.result?.action))turn.result.action.jobId??=status?.artifacts?.find(a=>a.id===button.dataset.cwArtifactId)?.jobId;
      if(id!==session)return;
      onReceipt(turn);
      await refresh();
    }catch(e){if(id===session&&token===panelRequest){const note=document.createElement('p');note.dataset.trainingControlError='';note.setAttribute('role','alert');note.textContent=e.message;if(feedback)feedback.append(note);else button.after(note);}}
    finally{actionBusy=false;button.disabled=false;syncTrainingOwners();renderConfirmation();}
  }
  tabbar.addEventListener('click',e=>{const closeButton=e.target.closest('[data-cw-tab-close]'),tab=e.target.closest('[data-cw-tab]');if(closeButton)void closeTab(closeButton.dataset.cwTabClose);else if(tab)void activateTab(tab.dataset.cwTab);});
  tabbar.addEventListener('keydown',e=>{const tab=e.target.closest('[data-cw-tab]');if(!tab)return;const i=tabs.findIndex(t=>t.key===tab.dataset.cwTab);let index;if(e.key==='ArrowRight')index=(i+1)%tabs.length;else if(e.key==='ArrowLeft')index=(i+tabs.length-1)%tabs.length;else if(e.key==='Home')index=0;else if(e.key==='End')index=tabs.length-1;else if(e.key==='Delete'&&tabs[i].view.type!=='status'){e.preventDefault();void closeTab(tabs[i].key);return;}else return;e.preventDefault();const key=tabs[index].key;void activateTab(key).then(()=>[...tabbar.querySelectorAll('[data-cw-tab]')].find(el=>el.dataset.cwTab===key)?.focus());});
  document.addEventListener('click',e=>{
    const sourceLink=e.target.closest('[data-job-source-url]');
    if(sourceLink){e.preventDefault();showJobSource(sourceLink.dataset.jobSourceUrl,sourceLink.dataset.jobSourceTitle||'岗位网页');return;}
    const action=e.target.closest('[data-workspace-action]'),prompt=e.target.closest('[data-workspace-prompt]'),artifact=e.target.closest('[data-workspace-artifact]'),profile=e.target.closest('[data-workspace-profile]');
    if(action)void decide(action);
    else if(e.target.closest('[data-cw-task-control]'))void prepareTaskControl(e.target.closest('[data-cw-task-control]'));
    else if(prompt)sendPrompt(prompt.dataset.workspacePrompt);
    else if(artifact)void showArtifact(artifact.dataset.workspaceArtifact);
    else if(profile||e.target.closest('[data-workspace-profiles]'))showProfiles();
    else if(e.target.closest('[data-workspace-status]'))void showStatus();
    else if(e.target.closest('[data-workspace-utility]'))showUtility(e.target.closest('[data-workspace-utility]').dataset.workspaceUtility);
    else if(e.target.closest('[data-cw-retry]'))selection?.type==='artifact'?void showArtifact(selection.id,selection.kind):void showStatus();
    else if(e.target.closest('[data-cw-supplement]')){$('#assistantMessage').placeholder='补充真实技能与经历，或告诉我如何调整画像…';if(matchMedia('(max-width:1100px)').matches)close();$('#assistantMessage').focus();}
  });
  $('#careerPanelClose').onclick=close;
  $('#careerResultsToggle').onclick=()=>panel.hidden||closeMotion?void showStatus():close();
  panel.addEventListener('keydown',e=>{if(e.defaultPrevented)return;if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}if(e.key==='Tab'&&matchMedia('(max-width:1100px)').matches){const els=[...panel.querySelectorAll('button,input,select,textarea,a[href],summary')].filter(el=>!el.disabled&&el.getClientRects().length);if(e.shiftKey&&document.activeElement===els[0]){e.preventDefault();els.at(-1)?.focus();}else if(!e.shiftKey&&document.activeElement===els.at(-1)){e.preventDefault();els[0]?.focus();}}});
  setInterval(()=>void refresh(),3500);
  return {
    applyTrainingReceipt(turn,replay=false){
      if(!trainingOnlyTurn(turn)||turn.conversationId!==session)return false;
      const action=rememberTraining(turn.result.action,replay),owner=trainingOwner(action);
      if(!owner)return false;
      if(!replay)owner.querySelector('[data-training-control-error]')?.remove();
      if(trainingJobId(action))owner.dataset.trainingJobId=trainingJobId(action);
      trainingEvent(owner,turn);syncActions();
      openTrainingConfirmation(action,replay);
      return true;
    },
    async prepareHistory(){
      const id=session,epoch=generation;if(!id)return;
      try{const next=await request('/api/assistant/workspace?conversationId='+encodeURIComponent(id));if(id===session&&epoch===generation)status=next;}catch{/* Persisted cards remain usable when status is temporarily unavailable. */}
    },
    switchSession(id){if(id===session)return;generation++;session=id;status=null;trainingActions.clear();close();tabs=[];activeTab='';renderTabs();body.innerHTML='';strip.hidden=true;$('#careerResultsCount').textContent='';void refresh();},
    observeTurn(turn,item,replay=false){
      if(session!==turn.conversationId)this.switchSession(turn.conversationId);
      if(this.applyTrainingReceipt(turn,replay)){item.remove();return;}
      const result=turn.result;
      if(trainingOnlyTurn(turn)){
        const a=rememberTraining(result.action,replay),root=document.createElement('section');
        root.className='cw-turn-results cw-inline-training';root.dataset.trainingOwner=a.id;root.dataset.workspaceOperation='training';
        if(trainingJobId(a))root.dataset.trainingJobId=trainingJobId(a);
        root.innerHTML='<div data-training-main></div><div data-training-confirmation aria-live="polite"></div>';
        const text=item.querySelector('.assistant-message-text');text.hidden=true;text.after(root);
        trainingEvent(root,turn);syncActions();
        openTrainingConfirmation(a,replay);
      }else{
        const html=workspaceResultHtml({...result,gaps:[...(result?.gaps||[]),...evidenceGaps(turn)]});if(html){const root=document.createElement('div');root.className='cw-turn-results';root.innerHTML=html;item.querySelector('.assistant-message-text').after(root);}
        for(const action of [result?.action,...(result?.additionalActions||[])].filter(isTrainingAction)){
          const a=rememberTraining(action,replay),owner=trainingOwner(a);
          for(const card of item.querySelectorAll('[data-workspace-action-card]'))if(card.dataset.workspaceActionCard===a.id&&!owner?.contains(card))card.remove();
        }
        syncActions();
      }
      if(result?.profile_view){
        const view=result.profile_view,button=document.createElement('button');
        button.type='button';button.className='cw-result-link';button.dataset.profileView=view.profile_id;button.textContent='查看个人画像 ↗';
        button.addEventListener('click',()=>showProfiles(view.profile_id,view.version));
        item.querySelector('.assistant-message-text').after(button);
        if(!replay)showProfiles(view.profile_id,view.version);
      }
      else if(!replay&&(result?.open==='profile'||result?.operation==='profile_library'&&result?.status==='ready'||result?.action?.operation==='profile_update')){
        const profileId=result.action?.profile_id||result.profile_id;
        if(selection?.type==='profiles')void profilePanel?.refresh({profileId,follow:!profileId});else showProfiles(profileId);
      }
      else if(!replay&&result?.mode==='workspace'&&result.open==='status')void showStatus();
      else if(!replay&&result?.mode==='workspace'&&['sources','discovery'].includes(result.open))showUtility(result.open);
      if(result?.sources?.length){
        const button=document.createElement('button'),recommended=result.sources.some(s=>s.verification||s.fit),title=recommended?'推荐岗位':'本轮证据';
        button.type='button';button.className='cw-result-link';button.innerHTML=`<span>${title}</span><span>${result.sources.length} 条 · 查看 ↗</span>`;
        button.onclick=()=>{
          const existing=item.querySelectorAll('.assistant-source-list .assistant-jobs > article');
          const html=`<div class="assistant-jobs cw-evidence-jobs">${result.sources.map((s,index)=>{
            if(s.source_type==='interview')return existing[index]?.outerHTML||`<article class="assistant-job"><h3>${escape(s.title)}</h3><blockquote>${escape(s.quote)}</blockquote></article>`;
            return renderJobSource(s,{index,panel:true});
          }).join('')}</div>`;
          beginView({type:'evidence',id:turn.turnId||String(turn.createdAt||''),html},title);body.innerHTML=html;
          for(const el of body.querySelectorAll('[id]'))el.removeAttribute('id');removeDeletedCards();
        };
        item.querySelector('.assistant-message-text').after(button);
      }
      void refresh();
    },
    openMaterialPanel(element){showMaterials(element);},
    closeMaterialPanel(){return closeTab(tabKey({type:'materials'}));},
    openCollection(id){openCollectionView(id);},
    refresh
  };
}
