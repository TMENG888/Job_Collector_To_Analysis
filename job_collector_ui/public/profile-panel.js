import {profileConfirmationHtml} from './profile-confirmation.js?v=20261126-confirm';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=v=>Number.isFinite(Date.parse(v))?new Date(v).toLocaleString('zh-CN',{hour12:false}):'未记录';
const fields=[['skills','技能'],['projects','项目与本人职责'],['business_experience','业务经历']];
export function profileDetailHtml(data){
  const c=data.current;if(!c)return '<div class="cw-empty"><h3>尚无已保存画像</h3></div>';
  const p=c.profile,active=data.active_id===c.profile_id;
  const evidence=value=>{const t=Array.isArray(value)?value.map(v=>v.text||'').filter(Boolean).join('\n'):value;return t?`<details class="pp-evidence"><summary>查看原文依据</summary><blockquote>${esc(t)}</blockquote></details>`:'';};
  const edit=(label,text)=>`<button type="button" class="ghost" data-pp-edit="${esc(text)}">${label}</button>`;
  return `<section class="pp-identity"><div><span class="pp-eyebrow">${active?'当前咨询画像':'正在浏览画像'}</span><h3>${esc(c.name)}</h3><p>${esc(c.target_role||'未标注岗位方向')} · v${c.revision}</p></div><span class="pp-state">${c.version===c.current_version?'已保存':'历史版本'}</span></section>
    <p class="pp-updated">更新于 ${esc(date(c.updated_at))}</p>
    <div class="pp-actions">${!active||c.version!==c.current_version?'<button type="button" class="primary" data-pp-select>选用此画像的当前版本</button>':''}<button type="button" class="danger" data-pp-delete${data.can_delete?'':' disabled'}>删除画像</button></div>
    <div data-pp-delete-confirm hidden role="group" aria-label="确认删除画像"><p>删除「${esc(c.name)}」及其全部画像版本？删除后无法撤销，原始简历仍保留在资料库。</p><div class="pp-actions"><button type="button" class="ghost" data-pp-delete-cancel>取消</button><button type="button" class="danger" data-pp-delete-confirmed>确认删除</button></div></div>
    <div class="pp-metrics" aria-label="画像内容数量">${fields.map(([key,label])=>`<div><strong>${(p[key]||[]).length}</strong><span>${label}</span></div>`).join('')}</div>
    <section class="pp-section"><h4>能力概述</h4><p>${esc(p.summary||'尚未生成概述')}</p></section>
    <div class="pp-map-intro"><strong>我的能力词图</strong></div>
    ${fields.map(([key,label],level)=>`<section class="pp-section pp-map-layer pp-layer-${key}" aria-label="${label}"><header><div><h4><span class="pp-level">0${level+1}</span>${label}<small>${(p[key]||[]).length} 项</small></h4></div>${edit('＋ 新增',`新增${label}：`)}</header><div class="pp-word-map" role="group" aria-label="${label}词图">${(p[key]||[]).map((s,i)=>`<span class="pp-word-wrap${key==='skills'?' pp-word-removable':''}"><button type="button" class="pp-word" data-pp-word="${key}:${i}" aria-pressed="false" aria-controls="pp-word-detail-${key}" title="${esc(s.name)}"><span>${esc(s.name)}</span>${key==='projects'?`<small>${s.responsibilities?.length||Number(!!s.responsibility)} 项职责</small>`:''}</button>${key==='skills'?`<button type="button" class="pp-word-remove" data-pp-edit="${esc(`删除技能「${s.name}」。`)}" aria-label="${esc(`删除技能：${s.name}`)}" title="${esc(`删除技能：${s.name}`)}"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"/><path d="m7 7 6 6m0-6-6 6"/></svg></button>`:''}</span>`).join('')||'<p class="pp-muted">未记录</p>'}</div><div id="pp-word-detail-${key}" data-pp-word-detail="${key}" hidden></div></section>`).join('')}
    <section class="pp-section"><header><div><h4>学历、资历与求职条件</h4></div>${edit('补充或纠正','补充或纠正我的学历、资历与求职条件：')}</header>${(data.current.policy?.facts||[]).map(f=>`<article class="pp-entry"><strong>${esc(f.label||f.key)}</strong>${evidence(f.evidence)}</article>`).join('')||'<p class="pp-muted">未记录</p>'}${data.current.policy?`<p class="pp-policy">当前筛选：${esc(data.current.policy.summary)}</p>`:''}</section>
    <section class="pp-section"><h4>待补充信息</h4>${p.unknowns?.length?`<ul>${p.unknowns.map(t=>`<li>${esc(t)}</li>`).join('')}</ul>`:'<p class="pp-muted">暂无</p>'}</section>
    <section class="pp-section"><h4>来源资料</h4>${c.sources.map(s=>`<div class="pp-source">${s.material_ids.length?s.material_ids.map(id=>`<button type="button" class="ghost" data-material-id="${esc(id)}">${esc(s.name||'查看来源资料')} ↗</button>`).join(''):`<span>${esc(s.name||(s.kind==='legacy'?'历史画像来源记录':'用户补充内容'))}</span>`}</div>`).join('')||'<p class="pp-muted">未记录来源文件关联。</p>'}</section>`;
}

export function mountProfilePanel(container,{request,conversationId,profileId='',version='',onReceipt,onSelected=()=>{},onEdit=null}){
  let disposed=false,sequence=0,data=null,selectedId=profileId,selectedVersion=version,busy=false,last='',editBase=null,editingId=null,reading=null;
  container.innerHTML='<div class="pp-panel"><div class="pp-toolbar"><label>浏览岗位画像<select data-pp-picker aria-label="浏览岗位画像"></select></label><button type="button" class="ghost" data-pp-refresh>刷新</button></div><p data-pp-status role="status" aria-live="polite"></p><div data-pp-content></div><div data-pp-drafts></div><form data-pp-form hidden><label for="pp-message">说明新增、修改或删除的内容</label><textarea id="pp-message" required maxlength="8000" rows="5" placeholder="填写真实经历及需要调整的内容"></textarea><div class="pp-actions"><button type="submit" class="primary">生成修改草稿</button><button type="button" class="ghost" data-pp-cancel>收起编辑</button></div><p data-pp-form-status role="status" aria-live="polite"></p></form></div>';
  const $=s=>container.querySelector(s),note=$('[data-pp-status]'),form=$('[data-pp-form]'),message=$('#pp-message'),formStatus=$('[data-pp-form-status]');
  function lock(value){busy=value;form.setAttribute('aria-busy',String(value));$('[data-pp-picker]').disabled=value;form.querySelectorAll('button,textarea').forEach(el=>el.disabled=value);$('[data-pp-content]').querySelectorAll('button').forEach(el=>el.disabled=value||el.matches('[data-pp-delete]')&&!data?.can_delete);}
  function refresh({follow=false,manual=false,profileId,version}={}){
    if(disposed||busy)return Promise.resolve();
    if(profileId){selectedId=profileId;selectedVersion=version||'';}else if(version!==undefined)selectedVersion=version;
    if(follow)selectedVersion='';
    const url='/api/assistant/workspace/profiles?'+new URLSearchParams({conversationId,...(!follow&&selectedId?{profileId:selectedId,...(selectedVersion?{version:selectedVersion}:{})}:{})});
    // Polling shares an in-flight read. Only a different identity/version can supersede it.
    if(reading?.url===url){reading.manual||=manual;return reading.promise;}
    const token=++sequence,operation={url,manual,promise:null};reading=operation;
    const content=$('[data-pp-content]'),picker=$('[data-pp-picker]');
    content.setAttribute('aria-busy','true');content.inert=true;
    note.textContent=data?'正在刷新画像…':'正在读取已保存画像…';
    if(!data){picker.innerHTML='<option value="">正在读取…</option>';picker.disabled=true;}
    operation.promise=(async()=>{try{
      const next=await request(url);
      if(disposed||token!==sequence)return;
      const signature=JSON.stringify(next);data=next;selectedId=next.selected_id||'';
      if(signature!==last){
        const oldScroll=container.scrollTop;
        $('[data-pp-picker]').innerHTML=next.profiles.map(p=>`<option value="${esc(p.profile_id)}">${esc(p.target_role||'未标注方向')} · ${esc(p.name)}</option>`).join('')||'<option value="">暂无画像</option>';
        $('[data-pp-picker]').value=selectedId;
        $('[data-pp-content]').innerHTML=profileDetailHtml(next);
        $('[data-pp-drafts]').innerHTML=(next.actions||[]).map(profileConfirmationHtml).join('');
        container.scrollTop=oldScroll;last=signature;
      }
      note.textContent=operation.manual?(selectedVersion?'已重新读取所选版本。':'已读取最新保存内容。'):'';
      if(!form.hidden&&editingId!==selectedId){form.hidden=true;message.value='';}
      if(!form.hidden&&editBase!==next.current?.version)formStatus.textContent='画像已产生新版本。请先保留输入，刷新核对后重新打开编辑；旧草稿不会覆盖新内容。';
    }catch(e){if(!disposed&&token===sequence){note.textContent='读取失败：'+e.message+'。可点击刷新重试。';if(!data)picker.innerHTML='<option value="">读取失败，请刷新重试</option>';}}
    finally{if(!disposed&&token===sequence){reading=null;content.setAttribute('aria-busy','false');content.inert=false;picker.disabled=busy||!data;}}
    })();
    return operation.promise;
  }
  const post=body=>request('/api/assistant/workspace/profiles',{conversationId,...body});
  container.addEventListener('click',async e=>{
    if(disposed||busy)return;
    if(e.target.closest('[data-pp-refresh]')){await refresh({manual:true});return;}
    if(reading)return;
    if(e.target.closest('[data-pp-delete]')&&data?.can_delete){
      $('[data-pp-delete-confirm]').hidden=false;$('[data-pp-delete-cancel]').focus();return;
    }
    if(e.target.closest('[data-pp-delete-cancel]')){
      $('[data-pp-delete-confirm]').hidden=true;$('[data-pp-delete]').focus();return;
    }
    if(e.target.closest('[data-pp-delete-confirmed]')){
      if(!data?.current||$('[data-pp-delete-confirm]').hidden)return;
      const target={profileId:data.current.profile_id,baseVersion:data.current.current_version};
      lock(true);note.textContent='正在删除画像…';
      try{
        const result=await post({action:'delete',...target});if(disposed)return;
        onSelected(result);container.dispatchEvent(new CustomEvent('career-profile-deleted',{bubbles:true,detail:{profileId:target.profileId}}));
        selectedId='';selectedVersion='';form.hidden=true;message.value='';last='';data=null;
        $('[data-pp-content]').innerHTML='';$('[data-pp-drafts]').innerHTML='';lock(false);
        await refresh({follow:true});if(!disposed){note.textContent=result.message;$('[data-pp-picker]').focus();}
      }catch(error){if(!disposed)note.textContent='删除失败：'+error.message;}
      finally{if(!disposed)lock(false);}
      return;
    }
    const word=e.target.closest('[data-pp-word]');
    if(word){
      const [key,index]=word.dataset.ppWord.split(':'),s=data.current?.profile[key]?.[Number(index)],label=fields.find(f=>f[0]===key)?.[1];if(!s)return;
      const area=$(`[data-pp-word-detail="${key}"]`),selected=word.getAttribute('aria-pressed')==='true';
      word.closest('.pp-word-map').querySelectorAll('[data-pp-word]').forEach(el=>el.setAttribute('aria-pressed','false'));
      area.hidden=selected;if(selected)return;word.setAttribute('aria-pressed','true');
      area.innerHTML=`<article class="pp-word-detail"><strong>${esc(s.name)}</strong>${s.qualification?`<p>当前描述：${esc(s.qualification)}</p>`:''}${s.responsibility?`<p>${esc(s.responsibility)}</p>`:''}<p class="pp-use">原文依据</p><blockquote>${esc(s.evidence||'尚未记录原文依据')}</blockquote><div class="pp-actions"><button type="button" class="ghost" data-pp-edit="${esc(`修改${label}「${s.name}」：`)}">在对话中编辑</button><button type="button" class="ghost" data-pp-edit="${esc(`删除${label}「${s.name}」。`)}">在对话中删除</button></div></article>`;
      return;
    }
    const edit=e.target.closest('[data-pp-edit]');
    if(edit){
      if(onEdit){onEdit({conversationId,profileId:data.current.profile_id,baseVersion:data.current.version,name:data.current.name,revision:data.current.revision,message:edit.dataset.ppEdit});return;}
      form.hidden=false;message.value=edit.dataset.ppEdit;editBase=data.current.version;editingId=data.current.profile_id;formStatus.textContent='';message.focus();form.scrollIntoView({block:'nearest'});return;
    }
    if(e.target.closest('[data-pp-cancel]')){form.hidden=true;return;}
    if(e.target.closest('[data-pp-select]')){
      lock(true);try{const result=await post({action:'select',profileId:selectedId});if(disposed)return;onSelected(result);selectedVersion='';lock(false);await refresh();note.textContent=result.message;}catch(error){if(!disposed)note.textContent=error.message;}finally{if(!disposed)lock(false);}
    }
  });
  $('[data-pp-picker]').addEventListener('change',async e=>{selectedId=e.target.value;selectedVersion='';form.hidden=true;await refresh();});
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(busy||reading||!message.value.trim())return;
    lock(true);formStatus.textContent='正在整理修改差异…';
    try{
      const turn=await post({action:'edit',profileId:editingId,baseVersion:editBase,message:message.value});
      if(disposed)return;
      if(turn.result?.status==='failed')throw Error(turn.answer||turn.result.message||'修改草稿生成失败');
      form.hidden=true;message.value='';lock(false);onReceipt(turn);await refresh();
      note.textContent=turn.result?.action?'修改草稿已生成，请核对下方差异并确认。':turn.answer||'处理完成';
    }catch(error){if(!disposed)formStatus.textContent=error.message;}finally{if(!disposed)lock(false);}
  });
  void refresh();
  return {refresh,dispose(){disposed=true;sequence++;}};
}
