import {confirmAction} from './confirmation-dialog.js?v=20261112-clear-prompts';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const n=v=>v==null?'—':Number(v).toLocaleString('zh-CN');
const collectionStates={partial:'部分完成',paused:'已暂停',failed:'采集异常',completed:'采集完成',ready:'待采集',running:'采集中',stopping:'暂停中',interrupted:'已中断'};
const states={queued:'待启动',drafting:'生成岗位规范',retrieving:'范围内召回',labeling:'标注中',training:'训练验收中',needs_samples:'样本不足',needs_validation:'召回待验证',failed:'失败',cancelled:'已取消',interrupted:'已中断',rejected:'未通过验收',cancelling:'正在停止'};
export function readinessCard(item,{busy=false}={}){
  const r=item.result,j=item.job,p=item.publication;
  const blockingJob=j&&!['needs_samples','needs_validation','rejected'].includes(j.status);
  const trainReady=r?.canStart&&!r.stale&&!item.preparing&&!blockingJob;
  const stage=j?.eligible?(p?.status==='ready'?'已分类发布并保存查询快照':p?.status==='preparation_failed'?'分类发布失败':'分类器已通过，等待分类发布'):states[j?.status];
  return `<article class="cw-readiness-card" data-readiness-id="${esc(item.taskId)}"><header><strong>${esc(item.role)}</strong><span>${esc(collectionStates[item.collectionStatus]||item.collectionStatus||'状态未提供')}</span></header><p class="cw-readiness-scope">来源：${esc(item.label)}<br>采集检索词：${esc(item.keywords?.join('、')||item.role)} · 仅本任务已入库数据</p><dl class="cw-readiness-counts">${[['已入库',item.rows],['有效去重正文',r?.usableRows],['完成双路评分',r?.scored],['≥0.36 疑似（去重）',r?.suspected]].map(([label,value])=>`<div><dt>${label}</dt><dd>${n(value)}</dd></div>`).join('')}</dl><p>${item.preparing?'正在准备目标技能职责和查询向量，未启动标注。':esc(r?.message||'正在读取本采集范围的准备情况…')}</p>${r?.coverage?`<p class="cw-readiness-scope">待处理 ${n(r.pending)} · 提取缺字段 ${n(r.empty)} · 证据不可核验 ${n(r.evidenceUnavailable)} · 单路上界已排除 ${n(r.excludedByUpperBound)}<br>固定标注样本内疑似 ${n(r.selectedSuspected)} / 143；标注后正例须 ≥125 才训练。</p>`:''}${r?.stale?'<p role="status">上次统计已过期，请刷新后再确认训练。</p>':''}${r?.checkedAt?`<small>统计时间 ${esc(new Date(r.checkedAt).toLocaleString('zh-CN'))}</small>`:''}${j?`<section class="cw-readiness-stage" aria-live="polite"><strong>${esc(stage||j.status)}</strong><p>${esc(j.message||'')}</p>${j.progress?`<p>进度 ${n(j.progress.done)} / ${n(j.progress.total)}</p>`:''}${p?.status==='ready'?`<p>快照 ${esc(p.publication?.id)} · 数据版本 ${esc(p.publication?.revision)}</p>`:''}${p?.error||j.dataPreparationError?`<p role="alert">${esc(p?.error||j.dataPreparationError)}</p>`:''}</section>`:''}<div class="cw-inline-actions"><button type="button" class="ghost" data-readiness-inspect="${esc(item.taskId)}" ${busy||item.preparing?'disabled':''}>刷新数量</button>${!r?.coverage&&!blockingJob?`<button type="button" class="secondary" data-readiness-prepare="${esc(item.taskId)}" ${busy||item.preparing?'disabled':''}>准备检索描述与向量</button>`:''}<button type="button" class="ghost" data-readiness-collection="${esc(item.taskId)}">查看／继续采集</button>${!blockingJob?`<button type="button" class="primary" data-readiness-start="${esc(item.taskId)}" ${busy||!trainReady?'disabled':''}>确认标注并训练</button>`:`${['failed','interrupted','cancelled'].includes(j.status)&&j.runId?`<button type="button" class="secondary" data-readiness-resume="${esc(j.id)}" ${busy?'disabled':''}>确认从断点继续</button>`:''}${['drafting','retrieving','labeling','training'].includes(j.status)?`<button type="button" class="ghost" data-readiness-stop="${esc(j.id)}" ${busy?'disabled':''}>停止训练</button>`:''}`}</div></article>`;
}
export function mountCollectionReadiness(root,{request,openCollection}){
  let disposed=false,loading=false,busy=false,page=0,items=[],timer;
  const base='/api/insights/collection-readiness';
  root.innerHTML='<section class="cw-readiness"><h3>待核实岗位数据</h3><p>TextCNN 提取技能、职责原文 → 双路向量相似度 → 调和平均 ≥0.36。疑似量供采集与训练准备参考，不是已确认正例。</p><p>每行对应一个采集任务及其检索词组，不扩展到全库。已有数据可先核对，无需等爬虫结束。</p><p data-readiness-notice role="status" aria-live="polite"></p><div data-readiness-list></div><div class="cw-inline-actions"><button type="button" class="ghost" data-readiness-prev>上一页</button><span data-readiness-page></span><button type="button" class="ghost" data-readiness-next>下一页</button></div></section>';
  const $=s=>root.querySelector(s),visible=()=>items.slice(page*8,page*8+8);
  function render(){if(disposed)return;const box=$('[data-readiness-list]');
    for(const el of [...box.children])if(!visible().some(i=>i.taskId===el.dataset.readinessId))el.remove();
    visible().forEach((item,index)=>{const html=readinessCard(item,{busy});let node=[...box.children].find(el=>el.dataset.readinessId===item.taskId);if(node?.dataset.html===html)return;const t=document.createElement('template');t.innerHTML=html;const next=t.content.firstElementChild;next.dataset.html=html;if(node)node.replaceWith(next);else box.insertBefore(next,box.children[index]||null);});
    $('[data-readiness-page]').textContent=items.length?`${page+1} / ${Math.ceil(items.length/8)}`:'暂无已入库采集数据';
    $('[data-readiness-prev]').disabled=page===0||busy;$('[data-readiness-next]').disabled=(page+1)*8>=items.length||busy;
  }
  async function inspect(id){const r=await request(base+'/inspect?taskId='+encodeURIComponent(id));if(disposed)return;const item=items.find(i=>i.taskId===id);if(item)item.result={...r,stale:false};render();}
  async function load(check=false){if(loading||disposed)return;loading=true;
    try{const data=await request(base);if(disposed)return;items=data.items;page=Math.min(page,Math.max(0,Math.ceil(items.length/8)-1));render();
      if(check)for(const item of visible()){if(disposed)break;if(!item.preparing&&(!item.result||item.result.stale))await inspect(item.taskId);}
    }catch(e){if(!disposed)$('[data-readiness-notice]').textContent='读取失败：'+e.message;}finally{loading=false;}
  }
  async function act(fn){if(busy)return;busy=true;render();$('[data-readiness-notice]').textContent='正在处理…';try{await fn();if(!disposed){$('[data-readiness-notice]').textContent='已更新';await load();}}catch(e){if(!disposed)$('[data-readiness-notice]').textContent=e.message;}finally{busy=false;render();}}
  root.onclick=event=>{const b=event.target.closest('button');if(!b||disposed)return;
    const d=b.dataset;
    if(d.readinessCollection)return openCollection(d.readinessCollection);
    if('readinessPrev'in d||'readinessNext'in d){page+='readinessPrev'in d?-1:1;render();void load(true);return;}
    if(d.readinessInspect)return void act(()=>inspect(d.readinessInspect));
    if(d.readinessPrepare)return void act(async()=>{if(await confirmAction('准备疑似数量','生成目标岗位技能与职责、准备查询向量，会调用 DeepSeek 和向量模型并产生用量。本步骤不会启动标注或训练。'))await request(base+'/prepare',{taskId:d.readinessPrepare,confirmed:true});});
    if(d.readinessStart)return void act(async()=>{const item=items.find(i=>i.taskId===d.readinessStart);if(await confirmAction('确认标注并训练',`使用“${item.label}”已入库范围：固定标注500条，正例至少125条且满足负例与独立评测要求才训练；验收通过后自动分类并保存查询快照。会产生模型费用，失败时保留结果，不自动重新付费。`))await request(base+'/start',{taskId:item.taskId,confirmed:true,fingerprint:item.result.fingerprint});});
    if(d.readinessResume)return void act(async()=>{if(await confirmAction('继续本轮','复用原范围及已有标签继续处理，新增模型请求可能产生费用。'))await request('/api/insights/training/resume',{id:d.readinessResume,confirmed:true});});
    if(d.readinessStop)return void act(()=>request('/api/insights/training/cancel',{id:d.readinessStop}));
  };
  void load(true);timer=setInterval(()=>{if(!document.hidden&&!busy)void load(true);},5000);
  return ()=>{disposed=true;clearInterval(timer);root.onclick=null;};
}
