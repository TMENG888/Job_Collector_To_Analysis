// Task cards stay in the answer at every lifecycle stage; only their own
// parameters/log disclosures may collapse. Never fold them into execution traces.
const taskCards='.assistant-collection-task,.assistant-collection-action,[data-preparation-card],[data-workspace-operation="training"],[data-workspace-operation="resume_training"],[data-workspace-operation="cancel_training"]';
export function collapseAssistantEvidence(supplement,turn){
  const record=document.createElement('details');record.className='assistant-run-summary';
  const summary=document.createElement('summary');summary.textContent=`执行记录与数据依据${turn.trace?.length?' · '+turn.trace.length+' 步工具':''}`;record.append(summary);
  const visible=[];
  for(const child of [...supplement.children]){
    if(child.matches(taskCards)||child.matches('.assistant-warning,[data-action-state="pending"],[data-action-state="executing"]'))visible.push(child);
    else record.append(child);
  }
  supplement.replaceChildren(...visible,...(record.children.length>1?[record]:[]));return record;
}

const processObservers=new WeakMap();
export function foldAssistantProcess(item,turn){
  let process=item.querySelector('.assistant-live-run');
  if(!process){process=document.createElement('details');process.className='assistant-live-run';process.dataset.state='completed';const summary=document.createElement('summary');summary.textContent=Number.isFinite(turn.duration_ms)?`用时 ${formatDuration(turn.duration_ms)} · 查看处理过程`:'查看处理过程';process.append(summary);item.querySelector('.assistant-message-text').before(process);}
  const pending='[data-action-state="pending"],[data-action-state="editing"],[data-action-state="executing"],[data-preparation-card][data-status="pending"],[data-preparation-card][data-status="paused"],[data-preparation-training-progress]:not([hidden]),[data-workspace-operation="training"],[data-workspace-decisions]:not([hidden]),.assistant-warning';
  const moveSettled=()=>{
    // Extract the outermost card, preserving its nested progress and controls.
    // This also repairs historic cards nested inside a closed evidence disclosure.
    for(const card of item.querySelectorAll(taskCards)){
      if(card.closest('.assistant-message,.assistant-subanswer')!==item)continue;
      const owner=card.parentElement.closest(taskCards);
      if(owner&&item.contains(owner))continue;
      if(card.parentElement!==item)item.append(card);
    }
    for(const node of [...process.children])if(node.matches(pending)||node.querySelector(pending))item.append(node);
    for(const node of [...item.children]){
      if(node===process||!node.matches('.assistant-message-evidence,[data-operation-usage],.cw-turn-results,.cw-result-link,[data-preparation-card]'))continue;
      if(node.matches(taskCards)||node.matches('[data-profile-view]')||node.matches(pending)||node.querySelector(pending))continue;
      process.append(node);
    }
    const empty=![...process.children].some(node=>node.tagName!=='SUMMARY'&&!node.hidden&&(node.textContent.trim()||node.querySelector('button,progress,img,svg')));
    if(process.hidden!==empty)process.hidden=empty;
  };
  moveSettled();
  if(!processObservers.has(item)){const observer=new MutationObserver(moveSettled);observer.observe(item,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','data-status','data-action-state','data-workspace-operation']});processObservers.set(item,observer);}
  process.open=false;
}

function formatDuration(ms){const seconds=Math.floor(ms/1000);return seconds>=60?`${Math.floor(seconds/60)}分${seconds%60}秒`:`${seconds}秒`;}
const operationNames={prepare_profile:'准备个人画像',read_profile:'读取个人画像',match_jobs:'召回合适岗位',verify_jobs:'核验岗位与个人证据',query_market:'查询市场数据',compose_answer:'整理比较与建议'};

// Live execution is an observable status feed, not a model's private reasoning.
export function createLiveAssistantRun(item,{labels={},renderMarkdown,onUpdate=()=>{}}){
  const text=item.querySelector('.assistant-message-text'),panel=document.createElement('details');
  panel.className='assistant-live-run';panel.open=true;panel.dataset.state='running';
  const summary=document.createElement('summary'),title=document.createElement('span'),clock=document.createElement('small');
  title.textContent='正在开始本轮任务';title.setAttribute('role','status');title.setAttribute('aria-live','polite');clock.setAttribute('aria-hidden','true');summary.append(title,clock);
  const plan=document.createElement('p');plan.className='assistant-live-plan';plan.hidden=true;
  const list=document.createElement('ol');list.className='assistant-live-tools';panel.append(summary,plan,list);text.before(panel);text.textContent='';item.setAttribute('aria-busy','true');
  const entries=new Map(),began=Date.now();let buffer='',shown=0,timer=null,started=0,ended=false;
  const tick=setInterval(()=>{clock.textContent=formatDuration(Date.now()-began);},1000);
  function draw(){
    timer=null;const letters=Array.from(buffer);
    const flush=document.hidden||Date.now()-started>2500;
    shown=flush?letters.length:Math.min(letters.length,shown+Math.max(18,Math.ceil((letters.length-shown)/20)));
    renderMarkdown(text,letters.slice(0,shown).join(''));onUpdate();
    if(shown<letters.length)timer=setTimeout(draw,32);
  }
  function append(value){buffer+=String(value||'');if(buffer.length>100000)throw new Error('回答长度超出显示上限');if(!started)started=Date.now();if(!timer)draw();}
  function step(event){
    let entry=entries.get(event.id);if(!entry){entry=document.createElement('li');entry.dataset.state='running';list.append(entry);entries.set(event.id,entry);}
    const name=operationNames[event.tool]||labels[event.tool]||event.tool||'系统工具',complete=event.type==='tool_end';
    const blocked=complete&&event.status==='blocked',dependent=blocked&&['verify_jobs','query_market'].includes(event.tool);
    entry.dataset.state=complete?(['failed','invalid_arguments'].includes(event.status)?'failed':blocked?'blocked':event.status==='skipped'?'skipped':'completed'):'running';
    const status=!complete?'调用中':event.status==='failed'?(event.phase==='validation'?'参数校验失败，未查数':event.phase==='retry_guard'?'已拦截重复调用':'执行失败'):event.status==='clarification'?'待补充条件':['collection_prepare_action','collection_edit_draft'].includes(event.tool)?'方案已准备，尚未执行':'已返回';
    const reason={classifier_missing:'缺少岗位分类器',publication_unavailable:'岗位数据尚未发布',profile_not_ready:'个人画像尚未准备完成',profile_missing:'缺少个人画像'}[event.message]||event.message;
    entry.textContent=`${event.target?event.target+' · ':''}${name} · ${blocked?(dependent?'已跳过（前置条件未满足）':'待准备'):event.status==='skipped'?'无需执行':status}${complete&&Number(event.rows)>0?' · '+Number(event.rows).toLocaleString('zh-CN')+' 条':''}${Number.isFinite(event.duration_ms)?' · '+(event.duration_ms/1000).toFixed(1)+' 秒':''}${complete&&['failed','blocked'].includes(event.status)&&reason?' · '+reason:''}`;
    title.textContent=complete?'工具已返回，正在继续处理':`正在调用：${name}`;
  }
  return {
    event(event){
      if(ended)return;
      if(event.type==='phase'||event.type==='answer_start'){
        title.textContent=event.message||'正在处理';
        if(event.message){const key='phase:'+event.phase;let note=entries.get(key);if(!note){note=document.createElement('li');note.dataset.state='completed';list.append(note);entries.set(key,note);}note.textContent=event.message;}
      }
      else if(event.type==='progress'){
        let entry=entries.get(event.id);if(!entry){step({type:'tool_start',...event});entry=entries.get(event.id);}
        let detail=entry.querySelector('p');if(!detail){detail=document.createElement('p');entry.append(detail);}detail.className='assistant-progress-detail';detail.textContent=(event.message||'正在处理')+(Number.isFinite(event.done)&&Number.isFinite(event.total)?` · ${event.done}/${event.total}`:'');
        title.textContent=`${event.target?event.target+' · ':''}${event.message||'正在处理'}`;
      }
      else if(event.type==='plan'){plan.hidden=false;plan.textContent='本轮计划：'+(event.steps||[]).join(' → ');}
      else if(event.type==='tool_start'||event.type==='tool_end')step(event);
      else if(event.type==='answer_delta')append(event.text);
      onUpdate();
    },
    async complete(answer,signal){
      // JSON compatibility uses the same paced, sanitized presentation. It never
      // resends the request or pretends a finished model is still thinking.
      if(buffer!==answer){buffer='';shown=0;append(answer);}
      title.textContent='答复已核验，正在呈现';
      while(shown<Array.from(buffer).length){if(signal?.aborted)throw new Error('本轮已停止');await new Promise(resolve=>setTimeout(resolve,32));}
      if(signal?.aborted)throw new Error('本轮已停止');
      this.stop(false);
    },
    stop(failed=true){ended=true;clearInterval(tick);clearTimeout(timer);timer=null;panel.open=false;panel.dataset.state=failed?'failed':'completed';title.textContent=`用时 ${formatDuration(Date.now()-began)} · ${failed?'本轮已停止':'处理完成'}`;clock.textContent='展开过程';item.setAttribute('aria-busy','false');
      for(const entry of entries.values())if(entry.dataset.state==='running'){entry.dataset.state='failed';entry.textContent+='（连接中断，结果待核对）';}
    },
  };
}
