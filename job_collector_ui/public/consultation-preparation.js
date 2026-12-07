const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names={pending:'等待确认',awaiting_training:'等待确认训练',checking:'检查数据',dispatching:'提交步骤',collecting:'采集岗位',training:'标注与训练',extracting:'提取职责',publishing:'分类与发布',ready:'准备完成',delivering:'正在回答',completed:'已完成',paused:'需要处理',cancelled:'已取消',superseded:'已停止'};
const trainingCard=a=>a.status==='awaiting_training'||a.status==='pending'&&a.confirmationStage==='training';
const title=a=>trainingCard(a)?`训练「${a.role}」分类器`:a.confirmationStage==='candidates'?`评估「${a.role}」疑似数据量`:`准备「${a.role}」的岗位数据`;
const confirmLabel=a=>a.confirmationStage==='candidates'?'评估疑似数据量':a.confirmationStage==='training'?'确认标注训练并继续分析':a.config?'确认采集':'确认准备分析';
const poolText=a=>a.pool?`${a.pool.usable==null?'':`可用去重正文 ${a.pool.usable} 条。`}${a.pool.candidates==null?'疑似候选：待评估':`疑似候选 ${a.pool.candidates} 条。`}`:'';
const sourceDetails=a=>{
  const s=a.pool?.sourceSummary;if(!s?.keywords?.length)return '';
  return `<p>历史相关检索词：${escape(s.keywords.join('、'))}</p><p>相关采集范围去重入库：<strong>${s.countStatus==='ready'&&s.rows!=null?Number(s.rows).toLocaleString()+' 条':'暂未取得统计'}</strong></p>`;
};
const channels={shixiseng:'实习僧',iguopin:'国聘',mohrss:'公共招聘网',jobonline:'就业在线',job51:'前程无忧',zhaopin:'智联招聘',liepin:'猎聘'};
const fee=a=>a.maxCost==null?'费用不限':`准备费用上限 ¥${a.maxCost}`;
const summary=a=>`${a.config?`${a.config.cities.length>6?a.config.cities.length+' 个城市（展开核对）':a.config.cities.join('、')} · ${a.config.platforms.map(p=>channels[p]||p).join('、')}`:'复用本机现有数据'} · ${fee(a)}`;
function parameters(a){
  if(!['pending','awaiting_training'].includes(a.status))return '';
  if(a.confirmationStage==='candidates')return '本次仅评估疑似数据量：DeepSeek生成目标技能与职责，复用TextCNN提取原文和双路向量，以调和平均0.36计数。不会标注、训练或启动采集；达到143条疑似及500条可用样本后，另行确认标注训练。'+(a.maxCost==null?'费用不限，记录实际用量和估算费用。':`费用上限 ¥${a.maxCost}。`);
  const c=a.config;return `${c?`采集范围：关键词 ${c.keywords.join('、')}；城市 ${c.cities.join('、')}；渠道 ${c.platforms.map(p=>channels[p]||p).join('、')}；按渠道可访问范围和安全分页预算采集。`:'复用本机已有岗位。'} 标注训练按目标方向从本机岗位库固定抽样 500 条；职责按需提取，单批最多 200 条。${a.maxCost==null?'费用不限，不设置阶段额度；用量和估算费用照常记录。':`费用上限 ¥${a.maxCost}（配置单价估算，非账单）；规范 10%、标注训练 60%、补充提取 20%、续答 10%，不足时暂停。`}采集确认不包含分类器训练，疑似评估也须单独确认；点击确认训练后，允许 DeepSeek / Qwen 处理目标岗位与脱敏 JD，训练完成后自动分类、提取及统计分析。`;
}
const stageKey=a=>JSON.stringify([a.confirmationStage,a.config]);
export function preparationCardHtml(a){
  return `<article class="assistant-collection-action assistant-preparation-card" data-preparation-card="${escape(a.id)}" data-revision="${a.revision}" data-status="${escape(a.status)}" data-stage-key="${escape(stageKey(a))}">
    <div class="assistant-collection-head"><h3 data-preparation-title>${escape(title(a))}</h3><span data-preparation-status>${escape(names[a.status]||a.status)}</span></div>
    <div class="preparation-current"><p data-preparation-message role="status" aria-live="polite" aria-atomic="true">${escape(a.message)}</p><p data-preparation-progress></p></div>
    <p class="preparation-scope" data-preparation-summary>${escape(summary(a))}</p>
    <p class="preparation-scope" data-preparation-pool ${a.pool?'':'hidden'}>${escape(poolText(a))}</p>
    <div class="preparation-scope" data-preparation-sources ${a.pool?.sourceSummary?.keywords?.length?'':'hidden'}>${sourceDetails(a)}</div>
    <div class="assistant-collection-buttons">
      <button type="button" class="primary" data-preparation-action="confirm" ${a.status==='pending'?'':'hidden'}>${confirmLabel(a)}</button>
      <button type="button" class="primary" data-preparation-action="confirm_training" ${a.status==='awaiting_training'?'':'hidden'}>确认训练并继续分析</button>
      <button type="button" class="secondary" data-preparation-action="recheck" ${a.status==='paused'&&a.pauseReason!=='budget'?'':'hidden'}>检查进度并继续</button>
      <button type="button" class="secondary" data-preparation-task ${a.collectionTaskId?'':'hidden'} data-career-collection="${escape(a.collectionTaskId||'')}">查看采集任务</button>
      <button type="button" class="secondary" data-preparation-training ${a.trainingArtifactId?'':'hidden'} data-workspace-artifact="${escape(a.trainingArtifactId||'')}">查看训练任务</button>
      <button type="button" class="ghost" data-preparation-action="cancel" ${['completed','cancelled','superseded'].includes(a.status)?'hidden':''}>取消</button>
    </div>
    <details class="preparation-plan"><summary>处理流程与费用明细</summary><ol>${(a.steps||[]).map(step=>`<li>${escape(step)}</li>`).join('')}</ol><p data-preparation-parameters ${parameters(a)?'':'hidden'}>${escape(parameters(a))}</p></details>
    <details data-preparation-editor ${a.status==='pending'?'':'hidden'}><summary>调整范围和费用</summary>
      <form data-preparation-form>
        ${a.config?`<label>城市（用逗号分隔）<textarea name="cities" rows="2">${escape(a.config.cities.join('，'))}</textarea></label><fieldset><legend>采集渠道</legend>${Object.entries(channels).map(([id,name])=>`<label><input type="checkbox" name="platforms" value="${id}" ${a.config.platforms.includes(id)?'checked':''}>${name}</label>`).join('')}</fieldset>`:''}
        <label>准备费用上限（元，可选；留空表示不限）<input type="number" name="maxCost" min="0.01" step="0.01" value="${a.maxCost??''}"></label>
        <button type="submit" class="secondary">保存调整</button>
      </form>
    </details>
    <p data-preparation-error role="alert" hidden></p>
  </article>`;
}
export function updatePreparationCard(card,a){
  if(card.dataset.stageKey!==stageKey(a)){
    const holder=card.ownerDocument.createElement('div');holder.innerHTML=preparationCardHtml(a);
    card.innerHTML=holder.firstElementChild.innerHTML;card.dataset.stageKey=stageKey(a);
  }
  card.dataset.revision=a.revision;card.dataset.status=a.status;
  const text=(selector,value)=>{const e=card.querySelector(selector);if(e&&e.textContent!==value)e.textContent=value;};
  text('[data-preparation-status]',names[a.status]||a.status);text('[data-preparation-message]',a.message||'');
  text('[data-preparation-title]',title(a));text('[data-preparation-pool]',poolText(a));card.querySelector('[data-preparation-pool]').hidden=!a.pool;
  const sources=card.querySelector('[data-preparation-sources]');sources.hidden=!a.pool?.sourceSummary?.keywords?.length;sources.innerHTML=sourceDetails(a);
  text('[data-preparation-progress]',a.progress?`${a.progress.phase||'当前步骤'}：${a.progress.done??0}${a.progress.total?' / '+a.progress.total:''}`:'');
  text('[data-preparation-parameters]',parameters(a));
  card.querySelector('[data-preparation-parameters]').hidden=!parameters(a);
  text('[data-preparation-summary]',summary(a));
  card.querySelector('[data-preparation-action="confirm"]').hidden=a.status!=='pending';
  card.querySelector('[data-preparation-action="confirm"]').textContent=confirmLabel(a);
  card.querySelector('[data-preparation-action="confirm_training"]').hidden=a.status!=='awaiting_training';
  card.querySelector('[data-preparation-action="recheck"]').hidden=a.status!=='paused'||a.pauseReason==='budget';
  card.querySelector('[data-preparation-action="cancel"]').hidden=['completed','cancelled','superseded'].includes(a.status);
  card.querySelector('[data-preparation-editor]').hidden=a.status!=='pending';
  const task=card.querySelector('[data-preparation-task]');task.hidden=!a.collectionTaskId;task.dataset.careerCollection=a.collectionTaskId||'';
  const training=card.querySelector('[data-preparation-training]');training.hidden=!a.trainingArtifactId;training.dataset.workspaceArtifact=a.trainingArtifactId||'';
}
export function installPreparationCards({root,request,getSession,isBusy,notify,onUpdate}){
  const pending=new Set();
  async function act(card,decision,changes){
    const id=card.dataset.preparationCard;if(pending.has(id)||isBusy()||!getSession())return;
    pending.add(id);card.setAttribute('aria-busy','true');const error=card.querySelector('[data-preparation-error]');error.hidden=true;
    for(const button of card.querySelectorAll('button'))button.disabled=true;
    try{const result=await request('/api/assistant/preparation',{conversationId:getSession(),actionId:id,decision,revision:Number(card.dataset.revision),...(changes?{changes}:{})});
      onUpdate(result.action);notify(decision==='confirm_training'?'已确认训练，训练完成后会继续分析并回答原问题。':decision==='confirm'?'已确认当前步骤，后续进度会显示在卡片中。':decision==='edit'?'调整已保存，请核对后确认。':'准备状态已更新。');
      if(decision==='edit')card.querySelector('[data-preparation-editor]').open=false;
    }catch(e){error.textContent=e.message;error.hidden=false;}
    finally{pending.delete(id);card.setAttribute('aria-busy','false');for(const button of card.querySelectorAll('button'))button.disabled=false;}
  }
  root.addEventListener('click',event=>{const button=event.target.closest('[data-preparation-action]');if(button)void act(button.closest('[data-preparation-card]'),button.dataset.preparationAction);});
  root.addEventListener('submit',event=>{const form=event.target.closest('[data-preparation-form]');if(!form)return;event.preventDefault();const data=new FormData(form),rawCost=String(data.get('maxCost')??'').trim(),changes={maxCost:rawCost?Number(rawCost):null};if(data.has('cities')){changes.cities=String(data.get('cities')).split(/[,，、\s]+/).filter(Boolean);changes.platforms=data.getAll('platforms');}void act(form.closest('[data-preparation-card]'),'edit',changes);});
}
