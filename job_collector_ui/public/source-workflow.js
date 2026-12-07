import {escapeSource as esc,sourceFields,processedSourceFields,renderSourceTable,renderSourceDetail} from './source-data.js?v=20261119-pipeline';
const n=value=>Number(value||0).toLocaleString('zh-CN');
export const workflowStages=[{id:'raw',title:'采集源数据',note:'任务内采集字段'},{id:'merged',title:'身份合并',note:'平台＋岗位ID去重'},{id:'cleaned',title:'字段清洗',note:'薪资、地区、学历经验'},{id:'ready',title:'洞察输入',note:'送往标注、筛选与分析'}];
const baseFields=['job_name','platform','company_name','salary','city','experience','employment_type','education','job_description','query_keyword','collected_at','task','job_id'];
const cleanedFields=['job_name','platform','company_name','original_salary','salary_midpoint_k','province','city','education','experience','employment_type','job_description','issues','processing_state'];
const readyFields=['job_name','platform','company_name','salary_midpoint_k','province','city','education','experience','employment_type','salary_usable','body_usable','region_usable','source_tasks'];
export function renderWorkflow(stage,counts={}){
  return workflowStages.map((s,i)=>`<button type="button" role="tab" id="sourceStage-${s.id}" aria-controls="sourceStagePanel" aria-selected="${stage===s.id}" tabindex="${stage===s.id?0:-1}" data-source-stage="${s.id}"><span class="source-stage-index">${i+1}</span><span><strong>${s.title}</strong></span><b>${counts[s.id]==null?'—':n(counts[s.id])}</b></button>`).join('');
}
export function renderProcessingDetail(result){
  return `<section class="source-comparison"><h3>清洗前后对照</h3><p class="source-muted">${result.processedAt?'已自动保存 · '+esc(result.processedAt):'规则预览 · 等待后台自动保存'} · 规则 ${esc(result.processed.version)}</p><div class="source-comparison-scroll"><table><thead><tr><th>字段</th><th>采集值</th><th>处理结果</th><th>处理依据</th></tr></thead><tbody>${result.changes.map(c=>`<tr><th>${esc(c.field)}</th><td>${esc(c.before)}</td><td>${esc(c.after)}</td><td>${esc(c.basis)}</td></tr>`).join('')}</tbody></table></div><p class="source-muted">关联任务：${result.origins.map(t=>esc(t.label)).join(' / ')}</p></section>${renderSourceDetail(result.raw)}`;
}
let installed;
export async function loadSourceWorkflow({api,toast}){
  if(installed){await installed.load();return;}
  const root=document.querySelector('#qualityView');if(!root)return;
  let stage=new URL(location.href).searchParams.get('stage')||'raw';if(!workflowStages.some(s=>s.id===stage)&&stage!=='issues')stage='raw';
  root.innerHTML=`<section class="source-pipeline" aria-label="岗位数据处理流程"><div class="source-pipeline-heading"><div><h2>数据处理流程</h2></div></div><div class="source-stages" role="tablist" aria-label="数据处理环节">${renderWorkflow(stage)}</div><div id="sourceRunStatus" class="source-run-status" role="status" aria-live="polite">正在读取自动处理状态…</div></section><section id="sourceStagePanel" role="tabpanel" aria-labelledby="sourceStage-${stage}"><div class="source-preview-heading"><h2 id="sourceStageTitle"></h2><button type="button" class="ghost" id="sourcePending">查看待补充记录</button></div><form id="sourceFilters" class="source-toolbar"><label>采集任务<select id="sourceTask"><option value="all">全部采集任务</option></select></label><label>平台<select id="sourcePlatform"><option value="all">全部平台</option></select></label><label class="source-search">搜索岗位数据<input id="sourceQuery" type="search" maxlength="120" placeholder="岗位、公司、城市或正文" autocomplete="off" /></label><button class="primary" type="submit">查询</button><button class="secondary" id="sourceRefresh" type="button">刷新预览</button></form><div class="source-controls"><div id="sourceStatus" role="status" aria-live="polite"></div><details class="source-column-picker"><summary>显示字段</summary><div id="sourceColumnOptions"></div></details></div><div id="sourceWarnings" class="source-warnings" hidden></div><div id="sourceTable" class="source-table-scroll" tabindex="0" role="region" aria-label="当前处理环节数据预览" aria-busy="false"></div><div class="source-pagination"><label>每页<select id="sourcePageSize"><option>20</option><option selected>50</option><option>100</option></select>条</label><span id="sourceRange"></span><div><button class="ghost" type="button" id="sourcePrev" disabled>上一页</button><span id="sourcePage">1 / 1</span><button class="ghost" type="button" id="sourceNext" disabled>下一页</button><label>跳至<input id="sourceJump" type="number" min="1" value="1" aria-label="跳转页码" />页</label><button class="secondary" type="button" id="sourceGo" disabled>跳转</button></div></div></section><dialog id="sourceDetailDialog" aria-labelledby="sourceDetailHeading"><header><h2 id="sourceDetailHeading">岗位记录与处理依据</h2><button class="ghost" type="button" id="sourceClose" aria-label="关闭记录详情">×</button></header><p id="sourceDetailTask" class="source-muted"></p><div id="sourceDetailContent"></div></dialog>`;
  const $=selector=>root.querySelector(selector);let current=null,busy=false,page=1,detailToken=0,run=null,timer=null,applied={taskId:'all',platform:'all',q:''},counts={};
  let selectedColumns=baseFields;
  function showRun(){
    const status=$('#sourceRunStatus');status.classList.toggle('source-error',run?.status==='failed');
    if(!run)status.textContent='等待后台自动同步与清洗…';
    else if(run.status==='running')status.textContent=run.message||'正在自动清洗…';
    else if(run.status==='failed')status.textContent='自动处理异常：'+(run.error||'任务中断')+'；后台将自动重试';
    else status.textContent=`已自动清洗 ${n(run.completed)} 条 · 洞察输入 ${n(run.ready)} 条 · 待补充 ${n(run.pending)} 条 · 复用 ${n(run.reused)} 条`;
    if(run?.warnings?.length)status.textContent+=` · ${run.warnings.length} 个采集任务同步异常`;
    if(!busy)updateStages();
  }
  function updateStages(){
    root.querySelectorAll('[data-source-stage]').forEach(button=>{button.setAttribute('aria-selected',String(button.dataset.sourceStage===stage));button.tabIndex=button.dataset.sourceStage===stage?0:-1;button.disabled=busy;button.querySelector('b').textContent=counts[button.dataset.sourceStage]==null?'—':n(counts[button.dataset.sourceStage]);});
  }
  function picker(){const fields=stage==='raw'||stage==='merged'?sourceFields:[...sourceFields,...processedSourceFields];$('#sourceColumnOptions').innerHTML=fields.map(([key,label])=>`<label><input type="checkbox" value="${key}"${selectedColumns.includes(key)?' checked':''} />${label}</label>`).join('');}
  function render(){if(current)$('#sourceTable').innerHTML=renderSourceTable(current.rows,selectedColumns);}
  function controls(){for(const element of $('#sourceFilters').elements)element.disabled=busy;$('#sourcePageSize').disabled=busy;$('#sourceJump').disabled=busy;$('#sourcePending').disabled=busy;$('#sourcePrev').disabled=busy||!current||page<=1;$('#sourceNext').disabled=busy||!current||page>=current.pages;$('#sourceGo').disabled=busy||!current;updateStages();showRun();}
  function stageHeading(){
    $('#sourceStageTitle').textContent=workflowStages.find(s=>s.id===stage)?.title||'待补充记录';$('#sourcePending').textContent=stage==='issues'?'返回洞察输入':'查看待补充记录';
    $('#sourceStagePanel').setAttribute('aria-labelledby',stage==='issues'?'sourceStageTitle':'sourceStage-'+stage);
  }
  async function load({reset=false,filters=false}={}){
    if(busy)return;if(filters){applied={taskId:$('#sourceTask').value,platform:$('#sourcePlatform').value,q:$('#sourceQuery').value.trim()};counts={};}if(reset)page=1;
    busy=true;controls();stageHeading();$('#sourceTable').setAttribute('aria-busy','true');$('#sourceStatus').classList.remove('source-error');$('#sourceStatus').textContent='正在读取当前环节数据…';
    try{const endpoint=stage==='raw'?'/api/knowledge/source-data':'/api/knowledge/processing';
      const result=await api(endpoint+'?'+new URLSearchParams({...applied,stage,page,pageSize:$('#sourcePageSize').value}),{timeoutMs:100000});current=result;page=result.scope.page;
      current.rows.forEach((row,i)=>row.rowNumber=(page-1)*result.scope.pageSize+i+1);counts={...counts,...result.counts,[stage]:result.total};
      $('#sourceTask').innerHTML='<option value="all">全部采集任务</option>'+result.tasks.map(t=>`<option value="${esc(t.id)}">${esc(t.label)}（${t.available?n(t.rows):'暂不可读'}）</option>`).join('');$('#sourceTask').value=applied.taskId;
      $('#sourcePlatform').innerHTML='<option value="all">全部平台</option>'+result.platforms.map(p=>`<option value="${esc(p.platform)}">${esc(p.platform)}（${n(p.rows)}）</option>`).join('');if(applied.platform!=='all'&&!result.platforms.some(p=>p.platform===applied.platform))$('#sourcePlatform').insertAdjacentHTML('beforeend',`<option value="${esc(applied.platform)}">${esc(applied.platform)}（0）</option>`);$('#sourcePlatform').value=applied.platform;
      $('#sourceStatus').textContent=`共 ${n(result.total)} 条${stage==='raw'?'采集记录':stage==='issues'?'待补充记录':'岗位记录'}${stage==='cleaned'||stage==='ready'?` · 本页 ${n(result.cachedPageRows)} 条已保存清洗结果`:''}`;
      $('#sourceWarnings').hidden=!result.warnings.length;$('#sourceWarnings').textContent=result.warnings.join('；');$('#sourcePage').textContent=`${page} / ${result.pages}`;$('#sourceJump').value=page;$('#sourceJump').max=result.pages;
      const start=result.total?(page-1)*result.scope.pageSize+1:0;$('#sourceRange').textContent=`显示 ${n(start)}—${n(start?start+result.rows.length-1:0)} 条`;render();
    }catch(error){current=null;$('#sourceStatus').classList.add('source-error');$('#sourceStatus').textContent='读取失败：'+error.message;$('#sourceTable').innerHTML='<p class="source-empty">请稍后刷新预览，或调整筛选条件。</p>';$('#sourceRange').textContent='';$('#sourcePage').textContent='—';}
    finally{busy=false;controls();$('#sourceTable').setAttribute('aria-busy','false');}
  }
  async function selectStage(next){if(busy)return;stage=next;selectedColumns=stage==='raw'||stage==='merged'?baseFields:stage==='cleaned'?cleanedFields:readyFields;picker();const url=new URL(location.href);url.searchParams.set('stage',stage);history.replaceState(history.state,'',url);await load({reset:true});}
  root.querySelector('.source-stages').addEventListener('click',event=>{const button=event.target.closest('[data-source-stage]');if(button)void selectStage(button.dataset.sourceStage);});
  root.querySelector('.source-stages').addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||busy)return;event.preventDefault();const tabs=[...root.querySelectorAll('[data-source-stage]')],at=tabs.indexOf(event.target);const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(at+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;tabs[next].focus();void selectStage(tabs[next].dataset.sourceStage);});
  $('#sourcePending').onclick=()=>void selectStage(stage==='issues'?'ready':'issues');
  $('#sourceFilters').onsubmit=event=>{event.preventDefault();void load({reset:true,filters:true});};$('#sourceTask').onchange=()=>{$('#sourcePlatform').value='all';void load({reset:true,filters:true});};$('#sourcePlatform').onchange=()=>void load({reset:true,filters:true});$('#sourceRefresh').onclick=()=>void load({reset:true,filters:true});$('#sourcePageSize').onchange=()=>void load({reset:true});
  $('#sourcePrev').onclick=()=>{if(!busy){page--;void load();}};$('#sourceNext').onclick=()=>{if(!busy){page++;void load();}};
  const jump=()=>{const target=Number($('#sourceJump').value);if(busy||!current)return;if(!Number.isSafeInteger(target)||target<1||target>current.pages){toast('请输入有效页码');return;}page=target;void load();};$('#sourceGo').onclick=jump;$('#sourceJump').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();jump();}};
  $('#sourceColumnOptions').onchange=event=>{const columns=[...root.querySelectorAll('#sourceColumnOptions input:checked')].map(e=>e.value);if(!columns.length){event.target.checked=true;toast('请至少保留一个字段');return;}selectedColumns=columns;render();};
  $('#sourceClose').onclick=()=>$('#sourceDetailDialog').close();$('#sourceDetailDialog').addEventListener('close',()=>detailToken++);
  $('#sourceTable').onclick=async event=>{const button=event.target.closest('[data-source-detail]');if(!button||!current||busy)return;const row=current.rows[Number(button.dataset.sourceDetail)],token=++detailToken;$('#sourceDetailTask').textContent=row.taskLabel;$('#sourceDetailContent').textContent='正在读取完整记录…';$('#sourceDetailDialog').showModal();try{const params=stage==='raw'?{taskId:row.taskId,platform:row.platform,jobId:row.jobId}:{...applied,stage,key:row.key,contentHash:row.contentHash};const result=await api((stage==='raw'?'/api/knowledge/source-data/detail':'/api/knowledge/processing/detail')+'?'+new URLSearchParams(params),{timeoutMs:30000});if(token===detailToken)$('#sourceDetailContent').innerHTML=stage==='raw'?renderSourceDetail(result.raw):renderProcessingDetail(result);}catch(error){if(token===detailToken)$('#sourceDetailContent').textContent=error.message;}};
  async function pollRun(){
    clearTimeout(timer);
    if(root.hidden||root.classList.contains('hidden')||document.hidden){timer=setTimeout(pollRun,5000);return;}
    try{const result=await api('/api/knowledge/processing/status');const previous=run?.id;const wasRunning=run?.status==='running';run=result.run;showRun();
      if(run?.status==='completed'&&(previous!==run.id||wasRunning))await load();
    }catch(error){$('#sourceRunStatus').textContent='自动处理状态暂不可读：'+error.message;}
    finally{timer=setTimeout(pollRun,run?.status==='running'?1500:5000);}
  }
  selectedColumns=stage==='raw'||stage==='merged'?baseFields:stage==='cleaned'?cleanedFields:readyFields;picker();installed={load};await load();await pollRun();
}
