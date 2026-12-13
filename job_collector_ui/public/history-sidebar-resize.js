// Layout controls only; opening/closing still uses the existing history state.
export function installHistoryResize(setOpen){
  const workspace=document.querySelector('.assistant-workspace'),history=document.querySelector('#assistantHistory'),toggle=document.querySelector('#assistantHistoryToggle');
  const storageKey='career-history-width-v1',handle=document.createElement('div');
  let preferred=238,pointer=null,startWidth=238,motion=null;
  try{const saved=Number(localStorage.getItem(storageKey));if(saved>0)preferred=saved;}catch{}
  handle.className='cw-history-splitter';handle.tabIndex=0;handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','vertical');handle.setAttribute('aria-controls','assistantHistory');handle.setAttribute('aria-label','调整历史聊天栏宽度，最窄时继续向左可收起');handle.title='拖动调整宽度，最大为窗口的三分之一；最窄时继续向左可收起；双击恢复默认';workspace.append(handle);
  const bounds=()=>{const max=Math.floor(window.innerWidth/3);return {min:Math.min(180,max),max};};
  const visible=()=>!workspace.classList.contains('assistant-history-collapsed')&&getComputedStyle(history).display!=='none';
  function save(width){preferred=width;try{localStorage.setItem(storageKey,String(width));}catch{}}
  function layout(width=preferred){
    if(motion)return;
    const {min,max}=bounds(),value=Math.round(Math.max(min,Math.min(max,width)));
    workspace.style.setProperty('--cw-history-width',value+'px');handle.hidden=!visible();
    handle.setAttribute('aria-valuemin',String(min));handle.setAttribute('aria-valuemax',String(max));handle.setAttribute('aria-valuenow',String(value));handle.setAttribute('aria-valuetext',`历史聊天栏宽度 ${value} 像素`);return value;
  }
  function finishDrag(){if(pointer===null)return;const id=pointer;pointer=null;if(handle.hasPointerCapture(id))handle.releasePointerCapture(id);workspace.classList.remove('cw-history-resizing');save(history.getBoundingClientRect().width);}
  function cancelMotion(){const old=motion;motion=null;old?.cancel();history.style.removeProperty('width');history.style.removeProperty('min-width');history.style.removeProperty('transform');workspace.classList.remove('cw-history-closing');}
  function collapse(){
    if(motion||!visible())return;
    finishDrag();save(startWidth);
    const finish=()=>{cancelMotion();setOpen(false);layout();toggle.focus();window.dispatchEvent(new Event('resize'));};
    if(matchMedia('(prefers-reduced-motion: reduce)').matches){finish();return;}
    const width=history.getBoundingClientRect().width;
    history.style.width=width+'px';history.style.minWidth=width+'px';history.inert=true;handle.hidden=true;
    toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-label','展开会话栏');workspace.classList.add('cw-history-closing');
    const options={duration:220,easing:'cubic-bezier(.22,1,.36,1)',fill:'forwards'};
    let animation;
    if(matchMedia('(max-width:900px)').matches)animation=history.animate([{transform:'translateX(0)'},{transform:'translateX(-100%)'}],options);
    else{
      const columns=getComputedStyle(workspace).gridTemplateColumns.split(' ').map(Number.parseFloat),from=columns.map(v=>v+'px').join(' ');columns[1]+=columns[0];columns[0]=0;
      // The fixed-width history slides left as its grid track releases space.
      animation=workspace.animate([{gridTemplateColumns:from},{gridTemplateColumns:columns.map(v=>v+'px').join(' ')}],options);
      const slide=history.animate([{transform:'translateX(0)'},{transform:'translateX(-100%)'}],options);
      animation.finished.then(()=>slide.cancel(),()=>slide.cancel());
    }
    motion=animation;animation.finished.then(()=>{if(motion===animation)finish();},()=>{});
  }
  handle.addEventListener('pointerdown',event=>{if(event.button!==0||motion||workspace.classList.contains('cw-panel-closing'))return;event.preventDefault();pointer=event.pointerId;startWidth=history.getBoundingClientRect().width;handle.setPointerCapture(pointer);workspace.classList.add('cw-history-resizing');});
  handle.addEventListener('pointermove',event=>{if(event.pointerId!==pointer)return;const requested=event.clientX-workspace.getBoundingClientRect().left;if(requested<bounds().min-16){collapse();return;}layout(requested);window.dispatchEvent(new Event('resize'));});
  for(const event of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(event,finishDrag);
  handle.addEventListener('dblclick',()=>{if(motion)return;save(layout(238));window.dispatchEvent(new Event('resize'));});
  handle.addEventListener('keydown',event=>{if(motion||workspace.classList.contains('cw-panel-closing'))return;const {min,max}=bounds(),width=history.getBoundingClientRect().width;if(event.key==='ArrowLeft'&&width<=min+1){event.preventDefault();startWidth=width;collapse();return;}const next=event.key==='ArrowLeft'?width-24:event.key==='ArrowRight'?width+24:event.key==='Home'?min:event.key==='End'?max:null;if(next===null)return;event.preventDefault();save(layout(next));window.dispatchEvent(new Event('resize'));});
  document.addEventListener('career-history-toggle',()=>{finishDrag();cancelMotion();layout();window.dispatchEvent(new Event('resize'));});
  new MutationObserver(()=>layout()).observe(workspace,{attributes:true,attributeFilter:['class']});
  window.addEventListener('resize',()=>{if(pointer===null)layout();});layout();
}
