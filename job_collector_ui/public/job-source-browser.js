const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function mountJobSourceBrowser(container,{url,title,onNavigate=()=>{}}){
  const api=window.jobSourceBrowser;
  container.classList.add('cw-source-browser-body');
  container.innerHTML=`<section class="cw-source-browser" aria-label="${escape(title||'岗位网页')}"><nav class="cw-source-browser-nav" aria-label="岗位网页导航"><button type="button" data-source-back aria-label="后退" disabled>←</button><button type="button" data-source-forward aria-label="前进" disabled>→</button><button type="button" data-source-reload aria-label="重新加载岗位网页">↻</button><span class="cw-source-address" title="${escape(url)}">${escape(url)}</span></nav><p class="cw-source-browser-status" role="status">正在打开招聘平台原始网页…</p><div class="cw-source-browser-surface" tabindex="-1"></div></section>`;
  const $=s=>container.querySelector(s),surface=$('.cw-source-browser-surface'),status=$('[role=status]'),address=$('.cw-source-address');
  let disposed=false,opened=false,frame=0,lastBounds='';
  const bounds=()=>{const b=surface.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height};};
  const render=s=>{if(disposed)return;status.textContent=s.error||(s.loading?'正在加载招聘平台网页…':'招聘平台原始网页 · 登录或验证请在网页内完成');$('[data-source-back]').disabled=!s.canGoBack;$('[data-source-forward]').disabled=!s.canGoForward;if(s.url&&s.url!=='about:blank'){address.textContent=s.url;address.title=s.url;onNavigate(s.url);}};
  const invoke=async(name,value)=>{try{const s=await api.command(name,value);render(s);return true;}catch(e){if(!disposed)status.textContent=e.message;return false;}};
  if(!api){status.textContent='内置网页查看需使用桌面版；浏览器版可通过下方链接查看。';surface.innerHTML=`<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">在浏览器新标签页打开原始岗位 ↗</a>`;$('[data-source-reload]').disabled=true;return()=>container.classList.remove('cw-source-browser-body');}
  const off=api.onState(render);
  function schedule(){cancelAnimationFrame(frame);frame=requestAnimationFrame(async()=>{if(disposed)return;const b=bounds();if(b.width<40||b.height<40){lastBounds='';void invoke('hide');return;}const signature=JSON.stringify(b);if(opened&&signature===lastBounds)return;lastBounds=signature;const success=await invoke(opened?'bounds':'open',opened?{bounds:b}:{url,bounds:b});if(!disposed&&success)opened=true;});}
  $('[data-source-back]').onclick=()=>void invoke('back');$('[data-source-forward]').onclick=()=>void invoke('forward');$('[data-source-reload]').onclick=()=>{if(opened)void invoke('reload');else{lastBounds='';schedule();}};
  const observer=new ResizeObserver(schedule);observer.observe(surface);window.addEventListener('resize',schedule);window.addEventListener('scroll',schedule,true);
  const visibility=()=>{if(document.hidden)void invoke('hide');else{lastBounds='';schedule();}};document.addEventListener('visibilitychange',visibility);
  schedule();
  return()=>{disposed=true;cancelAnimationFrame(frame);observer.disconnect();off();window.removeEventListener('resize',schedule);window.removeEventListener('scroll',schedule,true);document.removeEventListener('visibilitychange',visibility);void api.command('hide').catch(()=>{});container.classList.remove('cw-source-browser-body');};
}
