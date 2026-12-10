import {confirmAction} from './confirmation-dialog.js?v=20261112-clear-prompts';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const n=v=>v==null?'—':Number(v).toLocaleString('zh-CN');
const collectionStates={partial:'部分完成',paused:'已暂停',failed:'采集异常',completed:'采集完成',ready:'待采集',running:'采集中',stopping:'暂停中',interrupted:'已中断'};
const states={queued:'待启动',drafting:'生成岗位规范',retrieving:'范围内召回',labeling:'标注中',training:'训练验收中',needs_samples:'样本不足',needs_validation:'召回待验证',failed:'失败',cancelled:'已取消',interrupted:'已中断',rejected:'未通过验收',cancelling:'正在停止'};
export function readinessCard(item,{busy=false,checking=false}={}){
  const r=item.result,j=item.job,p=item.publication;
  const blockingJob=j&&!['needs_samples','needs_validation','rejected'].includes(j.status);
  const trainReady=!checking&&r?.canStart&&!r.stale&&!item.preparing&&!blockingJob;
  const stage=j?.eligible?(p?.status==='ready'?'已发布':p?.status==='preparation_failed'?'发布失败':'待发布'):states[j?.status];
  const readiness=item.preparing?'准备中':r?.canStart?'已达标':({failed:'准备失败',needs_samples:'样本不足',needs_query:'待准备',needs_query_embedding:'待准备',needs_preparation:'待准备'})[r?.status]||'待核实';
  return `<article class="cw-readiness-card" data-readiness-id="${esc(item.taskId)}"><header><strong>${esc(item.role)}</strong><span>${esc(collectionStates[item.collectionStatus]||item.collectionStatus||'状态未提供')}</span></header><p class="cw-readiness-scope">来源：${esc(item.label)}<br>采集检索词：${esc(item.keywords?.join('、')||item.role)}</p><dl class="cw-readiness-counts">${[['已入库',item.rows],['有效正文',r?.usableRows],['已评分',r?.scored],['疑似岗位',r?.suspected]].map(([label,value])=>`<div><dt>${label}</dt><dd>${n(value)}</dd></div>`).join('')}</dl>${r?.stale?'<p data-readiness-part="stale" role="status">待刷新</p>':`<p data-readiness-part="readiness">${esc(readiness)}</p>`}${j?`<section class="cw-readiness-stage" aria-live="polite"><strong>${esc(stage||j.status)}</strong>${j.progress?`<p data-readiness-part="progress">进度 ${n(j.progress.done)} / ${n(j.progress.total)}</p>`:''}${p?.error||j.dataPreparationError?`<p role="alert">${esc(p?.error||j.dataPreparationError)}</p>`:''}</section>`:''}<div class="cw-inline-actions"><button type="button" class="ghost" data-readiness-inspect="${esc(item.taskId)}" ${busy||item.preparing?'disabled':''}>刷新数量</button>${!r?.coverage&&!blockingJob?`<button type="button" class="secondary" data-readiness-prepare="${esc(item.taskId)}" ${busy||item.preparing?'disabled':''}>准备数据</button>`:''}<button type="button" class="ghost" data-readiness-collection="${esc(item.taskId)}">查看／继续采集</button>${!blockingJob?`<button type="button" class="primary" data-readiness-start="${esc(item.taskId)}" ${busy||!trainReady?'disabled':''}>确认标注并训练</button>`:`${['failed','interrupted','cancelled'].includes(j.status)&&j.runId?`<button type="button" class="secondary" data-readiness-resume="${esc(j.id)}" ${busy?'disabled':''}>确认从断点继续</button>`:''}${['drafting','retrieving','labeling','training'].includes(j.status)?`<button type="button" class="ghost" data-readiness-stop="${esc(j.id)}" ${busy?'disabled':''}>停止训练</button>`:''}`}</div></article>`;
}
// Keep persistent controls and card containers when only their contents change.
// Keys distinguish optional sections and actions from their adjacent siblings.
function nodeKey(node){
  if(node.nodeType!==1)return null;
  const action=[...node.attributes].find(a=>a.name.startsWith('data-readiness-'));
  return `${node.tagName}:${action?`${action.name}=${action.value}`:node.className||node.getAttribute('role')||''}`;
}
function patchNode(node,next){
  if(node.nodeType===3){if(node.data!==next.data)node.data=next.data;return;}
  for(const attr of [...node.attributes])if(!next.hasAttribute(attr.name))node.removeAttribute(attr.name);
  for(const attr of next.attributes)if(node.getAttribute(attr.name)!==attr.value)node.setAttribute(attr.name,attr.value);
  const remaining=[...node.childNodes];
  let cursor=node.firstChild;
  for(const child of [...next.childNodes]){
    const match=remaining.find(old=>old.nodeType===child.nodeType&&nodeKey(old)===nodeKey(child));
    if(match){
      remaining.splice(remaining.indexOf(match),1);
      patchNode(match,child);
      if(match!==cursor)node.insertBefore(match,cursor);
      cursor=match.nextSibling;
    }else node.insertBefore(child,cursor);
  }
  for(const old of remaining)old.remove();
}
export function mountCollectionReadiness(root,{request,openCollection}){
  let disposed=false,loading=null,busy=false,page=0,items=[],timer,noticeError=false;
  const checking=new Set(),rendered=new WeakMap();
  const base='/api/insights/collection-readiness';
  root.innerHTML='<section class="cw-readiness"><h3>待核实岗位数据</h3><p data-readiness-notice role="status" aria-live="polite"></p><div data-readiness-list></div><div class="cw-inline-actions"><button type="button" class="ghost" data-readiness-prev>上一页</button><span data-readiness-page></span><button type="button" class="ghost" data-readiness-next>下一页</button></div></section>';
  const $=s=>root.querySelector(s),visible=()=>items.slice(page*8,page*8+8);
  function notice(message,error=false){if(disposed)return;noticeError=error;if($('[data-readiness-notice]').textContent!==message)$('[data-readiness-notice]').textContent=message;}
  function render(){if(disposed)return;const box=$('[data-readiness-list]'),focused=root.contains(document.activeElement)?document.activeElement:null;
    for(const el of [...box.children])if(!visible().some(i=>i.taskId===el.dataset.readinessId))el.remove();
    visible().forEach((item,index)=>{
      const html=readinessCard(item,{busy,checking:checking.has(item.taskId)});
      let node=[...box.children].find(el=>el.dataset.readinessId===item.taskId);
      if(!node||rendered.get(node)!==html){
        const t=document.createElement('template');t.innerHTML=html;
        if(node)patchNode(node,t.content.firstElementChild);
        else node=t.content.firstElementChild;
        rendered.set(node,html);
      }
      if(box.children[index]!==node)box.insertBefore(node,box.children[index]||null);
    });
    const pageText=items.length?`${page+1} / ${Math.ceil(items.length/8)}`:'暂无已入库采集数据';
    if($('[data-readiness-page]').textContent!==pageText)$('[data-readiness-page]').textContent=pageText;
    $('[data-readiness-prev]').disabled=page===0||busy;$('[data-readiness-next]').disabled=(page+1)*8>=items.length||busy;
    if(focused&&root.contains(focused)&&!focused.disabled&&document.activeElement!==focused)focused.focus({preventScroll:true});
  }
  const readResult=async id=>({...await request(base+'/inspect?taskId='+encodeURIComponent(id)),stale:false});
  async function inspect(id){
    try{
      const result=await readResult(id);if(disposed)return;
      const item=items.find(i=>i.taskId===id);if(item)item.result=result;
    }catch(e){
      if(!disposed){const item=items.find(i=>i.taskId===id);if(item?.result)item.result={...item.result,stale:true};}
      throw e;
    }finally{render();}
  }
  function load(check=false){
    if(disposed)return Promise.resolve();
    if(loading)return loading;
    loading=(async()=>{
      try{
        const data=await request(base);if(disposed)return;
        const nextItems=data.items;
        const nextPage=Math.min(page,Math.max(0,Math.ceil(nextItems.length/8)-1));
        const pending=check?nextItems.slice(nextPage*8,nextPage*8+8).filter(item=>!item.preparing&&(!item.result||item.result.stale)):[];
        for(const item of pending)checking.add(item.taskId);
        // Show the initial list promptly even when inspections are slow. Its
        // pending results cannot enable training until the checks complete.
        if(!items.length){
          items=nextItems.map(item=>checking.has(item.taskId)&&item.result?{...item,result:{...item.result,stale:false}}:item);
          page=nextPage;
        }
        // Leave the last snapshot in place while refreshing. Only the training
        // action is disabled until freshness is confirmed; no stale-state flash.
        render();
        const errors=[];
        for(const item of pending){
          if(disposed)return;
          try{item.result=await readResult(item.taskId);}
          catch(e){errors.push(e.message);if(item.result)item.result={...item.result,stale:true};}
        }
        if(disposed)return;
        items=nextItems;page=Math.min(page,Math.max(0,Math.ceil(items.length/8)-1));
        if(errors.length)notice('读取失败：'+errors.join('；'),true);
        else if(noticeError)notice('');
      }catch(e){
        if(!disposed){
          // A failed refresh cannot leave an old training authorization enabled.
          for(const item of items)if(item.result)item.result={...item.result,stale:true};
          notice('读取失败：'+e.message,true);
        }
      }finally{checking.clear();render();loading=null;}
    })();
    return loading;
  }
  async function act(fn,{reload=true}={}){
    if(busy||disposed)return;
    busy=true;render();notice('正在处理…');
    try{
      // Finish an older poll before a mutation/manual refresh so it cannot
      // overwrite the new result or a freshly returned fingerprint.
      await loading;if(disposed)return;
      await fn();if(disposed)return;
      notice('已更新');
      if(reload)await load(true);
    }catch(e){notice(e.message,true);}
    finally{busy=false;render();}
  }
  root.onclick=event=>{const b=event.target.closest('button');if(!b||b.disabled||disposed)return;
    const d=b.dataset;
    if(d.readinessCollection)return openCollection(d.readinessCollection);
    if('readinessPrev'in d||'readinessNext'in d){page+='readinessPrev'in d?-1:1;render();void (async()=>{await loading;if(!disposed)await load(true);})();return;}
    if(d.readinessInspect)return void act(()=>inspect(d.readinessInspect),{reload:false});
    if(d.readinessPrepare)return void act(async()=>{if(await confirmAction('准备疑似数量','生成目标岗位技能与职责、准备查询向量，会调用 DeepSeek 和向量模型并产生用量。本步骤不会启动标注或训练。'))await request(base+'/prepare',{taskId:d.readinessPrepare,confirmed:true});});
    if(d.readinessStart)return void act(async()=>{const item=items.find(i=>i.taskId===d.readinessStart);if(!item?.result?.canStart||item.result.stale||item.preparing||checking.has(item.taskId)||(item.job&&!['needs_samples','needs_validation','rejected'].includes(item.job.status)))throw Error('准备情况已变化，请刷新数量后再确认训练。');if(await confirmAction('确认标注并训练',`使用“${item.label}”已入库范围：固定标注500条，正例至少125条且满足负例与独立评测要求才训练；验收通过后自动分类并保存查询快照。会产生模型费用，失败时保留结果，不自动重新付费。`)){if(disposed)return;await request(base+'/start',{taskId:item.taskId,confirmed:true,fingerprint:item.result.fingerprint});}});
    if(d.readinessResume)return void act(async()=>{if(await confirmAction('继续本轮','复用原范围及已有标签继续处理，新增模型请求可能产生费用。'))await request('/api/insights/training/resume',{id:d.readinessResume,confirmed:true});});
    if(d.readinessStop)return void act(()=>request('/api/insights/training/cancel',{id:d.readinessStop}));
  };
  void load(true);timer=setInterval(()=>{if(!document.hidden&&!busy)void load(true);},5000);
  return ()=>{disposed=true;clearInterval(timer);root.onclick=null;};
}
