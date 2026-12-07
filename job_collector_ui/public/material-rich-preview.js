const office=['doc','docx','xls','xlsx','ppt','pptx'];
const make=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;};
const button=(label,fn)=>{const b=make('button','material-tool',label);b.type='button';b.onclick=fn;return b;};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let pdfModule;
async function pdfLibrary(){
 if(!pdfModule)pdfModule=import('/vendor/pdfjs/pdf.mjs').then(m=>{m.GlobalWorkerOptions.workerSrc='/vendor/pdfjs/pdf.worker.mjs';return m;});
 return pdfModule;
}
async function pdfViewer(host,url,{slides=false,alive=()=>true}={}){
 const library=await pdfLibrary();if(!alive())return()=>{};
 const task=library.getDocument({url,cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/pdfjs/standard_fonts/',wasmUrl:'/vendor/pdfjs/wasm/',isEvalSupported:false});
 let disposed=false,observer,resize;const renders=new Set();
 const cleanup=()=>{disposed=true;observer?.disconnect();resize?.disconnect();for(const r of renders)r.cancel?.();task.destroy();};
 const pdf=await task.promise;if(!alive()){cleanup();return()=>{};}
 host.replaceChildren();host.classList.add('material-pdf-host');
 const toolbar=make('div','material-document-tools'),count=make('span','material-page-count',`${pdf.numPages} ${slides?'张幻灯片':'页'}`),select=make('select');select.setAttribute('aria-label','预览缩放');
 for(const [v,t] of [['fit','适合宽度'],['0.75','75%'],['1','100%'],['1.25','125%'],['1.5','150%'],['2','200%']]){const o=make('option','',t);o.value=v;select.append(o);}
 toolbar.append(count,select);host.append(toolbar);
 const layout=make('div','material-document-layout'),rail=make('nav','material-slide-rail'),pages=make('div','material-document-pages');rail.setAttribute('aria-label','幻灯片缩略图');
 if(slides)layout.append(rail);layout.append(pages);host.append(layout);
 const rows=[];let epoch=0;
 for(let n=1;n<=pdf.numPages;n++){
  const page=await pdf.getPage(n);if(disposed||!alive()){cleanup();return()=>{};}
  const section=make('section','material-page'),label=make('div','material-page-label',`${slides?'幻灯片':'第'} ${n}${slides?'':' 页'}`),paper=make('div','material-page-paper');
  section.setAttribute('aria-label',`${slides?'幻灯片':'第'} ${n} 页`);section.append(label,paper);pages.append(section);rows.push({page,section,paper,drawn:0});
  if(slides){
   const thumb=button(String(n),()=>section.scrollIntoView({block:'start',behavior:'smooth'}));thumb.setAttribute('aria-label',`查看第 ${n} 张幻灯片`);const c=make('canvas');thumb.prepend(c);rail.append(thumb);const v=page.getViewport({scale:104/page.getViewport({scale:1}).width});c.width=v.width;c.height=v.height;const r=page.render({canvasContext:c.getContext('2d'),viewport:v});renders.add(r);await r.promise.finally(()=>renders.delete(r));
  }
 }
 async function draw(row){
  if(disposed||row.drawn===epoch)return;row.drawn=epoch;const version=epoch,viewport=row.viewport,dpr=Math.min(devicePixelRatio||1,2),canvas=make('canvas'),layer=make('div','textLayer');
  canvas.width=Math.floor(viewport.width*dpr);canvas.height=Math.floor(viewport.height*dpr);canvas.style.width=viewport.width+'px';canvas.style.height=viewport.height+'px';row.paper.replaceChildren(canvas,layer);
  const render=row.page.render({canvasContext:canvas.getContext('2d'),viewport,transform:dpr!==1?[dpr,0,0,dpr,0,0]:null});renders.add(render);
  try{await render.promise;if(disposed||version!==epoch)return;const text=new library.TextLayer({textContentSource:await row.page.getTextContent(),container:layer,viewport});await text.render();}
  catch(e){if(e.name!=='RenderingCancelledException'&&!disposed){row.paper.textContent='该页加载失败，请重新打开预览';}}
  finally{renders.delete(render);}
 }
 function arrange(){
  if(disposed)return;epoch++;observer?.disconnect();for(const r of renders)r.cancel?.();
  const width=Math.max(180,pages.clientWidth-40);
  observer=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting)draw(rows.find(r=>r.section===e.target));},{root:pages,rootMargin:'400px'});
  for(const row of rows){const natural=row.page.getViewport({scale:1}),scale=select.value==='fit'?Math.min(width/natural.width,2):Number(select.value);row.viewport=row.page.getViewport({scale});row.paper.style.width=row.viewport.width+'px';row.paper.style.height=row.viewport.height+'px';row.paper.style.setProperty('--scale-factor',scale);row.paper.replaceChildren();observer.observe(row.section);}
 }
 select.onchange=arrange;let timer;resize=new ResizeObserver(()=>{clearTimeout(timer);timer=setTimeout(arrange,120);});resize.observe(pages);arrange();return cleanup;
}
function sheetViewer(host,data){
 host.replaceChildren();host.classList.remove('material-pdf-host');const tabs=make('div','material-sheet-tabs'),formula=make('div','material-formula-bar'),address=make('b','','A1'),value=make('span','','选择单元格查看完整内容'),scroller=make('div','material-sheet-scroll');formula.append(address,value);host.append(formula,scroller,tabs);
 const colName=n=>{let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
 function show(index){
  tabs.querySelectorAll('button').forEach((b,i)=>b.setAttribute('aria-selected',String(i===index)));const sheet=data.sheets[index];scroller.replaceChildren();scroller.scrollTop=0;scroller.scrollLeft=0;
  const table=make('table','material-sheet-grid'),columns=make('colgroup'),head=make('thead'),hr=make('tr');table.style.width=(44+sheet.widths.reduce((n,w)=>n+w,0))+'px';for(const w of [44,...sheet.widths]){const col=make('col');col.style.width=w+'px';columns.append(col);}table.append(columns);hr.append(make('th','',''));sheet.widths.forEach((w,i)=>{const th=make('th','',colName(i));th.style.minWidth=w+'px';hr.append(th);});head.append(hr);table.append(head);const body=make('tbody');table.append(body);scroller.append(table);
  const starts=new Map(),covered=new Set();for(const m of sheet.merges){starts.set(`${m.r}:${m.c}`,m);for(let r=m.r;r<m.r+m.rows;r++)for(let c=m.c;c<m.c+m.cols;c++)if(r!==m.r||c!==m.c)covered.add(`${r}:${c}`);}
  let rendered=0;
  function more(){const end=Math.min(sheet.rows.length,rendered+150);for(let r=rendered;r<end;r++){
   const tr=make('tr');tr.style.height=sheet.heights[r]+'px';tr.append(make('th','',String(r+1)));
   sheet.rows[r].forEach((cell,c)=>{if(covered.has(`${r}:${c}`))return;const td=make('td','',cell.text);td.title=cell.formula||cell.text;td.tabIndex=0;td.setAttribute('aria-label',`${colName(c)}${r+1} ${cell.text.slice(0,80)}`);const merge=starts.get(`${r}:${c}`);if(merge){td.rowSpan=merge.rows;td.colSpan=merge.cols;}if(cell.bold)td.style.fontWeight='700';if(/^#[0-9a-f]{6}$/i.test(cell.color))td.style.color=cell.color;if(/^#[0-9a-f]{6}$/i.test(cell.background))td.style.background=cell.background;if(['left','center','right'].includes(cell.align))td.style.textAlign=cell.align;if(cell.wrap)td.style.whiteSpace='pre-wrap';
    const choose=()=>{body.querySelector('.selected')?.classList.remove('selected');td.classList.add('selected');address.textContent=colName(c)+(r+1);value.textContent=cell.formula||cell.text;};td.onclick=choose;td.onfocus=choose;tr.append(td);
   });body.append(tr);
  }rendered=end;}
  more();scroller.onscroll=()=>{if(scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<400)more();};
  let note=host.querySelector('.material-sheet-limit');note?.remove();if(sheet.truncated||data.truncated)host.append(make('p','material-sheet-limit',`网格显示 ${sheet.rows.length} 行 / ${sheet.totalRows} 行、${sheet.widths.length} 列 / ${sheet.totalColumns} 列；完整内容可下载原文件。`));
 }
 tabs.setAttribute('role','tablist');data.sheets.forEach((s,i)=>{const b=button(s.name,()=>show(i));b.setAttribute('role','tab');tabs.append(b);});if(data.sheets.length)show(0);else scroller.textContent='工作簿没有可见工作表';
 return()=>{scroller.onscroll=null;};
}
export async function mountRichPreview({viewer,tabs,document:d,request,baseUrl,isCurrent}){
 let disposed=false,release=()=>{},viewVersion=0,sourceDraft;const alive=()=>!disposed&&isCurrent(),originalUrl=baseUrl()+`/api/assistant/material/file?id=${d.id}`;
 function clear(){viewVersion++;release();release=()=>{};viewer.replaceChildren();viewer.className='material-file-viewer';}
 function mode(label,fn,first=false){const b=button(label,async()=>{tabs.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));clear();const token=viewVersion;const still=()=>alive()&&token===viewVersion;try{await fn(still);}catch(e){if(still())viewer.replaceChildren(make('p','material-error',e.message||'预览加载失败'),button('重试预览',()=>b.click()));}});tabs.append(b);if(first)b.click();return b;}
 const text=async still=>{const text=d.text||(await request(`/api/assistant/material?id=${d.id}`)).text;if(still())viewer.append(make('pre','material-text-preview',text||'暂无解析正文，可查看原文件预览。'));};
 async function prepared(still,source){
  const status=make('p','material-preview-loading','正在生成保留排版的预览…');viewer.append(status);
  let result=source===undefined?await request(`/api/assistant/material/preview?id=${d.id}&retry=1`):await request('/api/assistant/material/preview',{id:d.id,source});
  while(still()&&result.status==='processing'){await delay(900);if(!still())return;result=await request(`/api/assistant/material/preview?id=${d.id}&revision=${result.revision}`);}
  if(!still())return;if(result.status!=='ready')throw Error(result.error||'暂时无法生成预览');status.remove();return result;
 }
 async function pdf(still){const r=await prepared(still);if(r&&still())release=await pdfViewer(viewer,baseUrl()+r.pdf_url,{slides:['ppt','pptx'].includes(d.format),alive:still});}
 if(office.includes(d.format)){
  if(['xls','xlsx'].includes(d.format))mode('工作表',async still=>{const r=await prepared(still);if(r&&still()){const response=await fetch(baseUrl()+r.sheet_url);if(!response.ok)throw Error('工作表读取失败');const data=await response.json();if(still())release=sheetViewer(viewer,data);}},true);
  mode(['ppt','pptx'].includes(d.format)?'幻灯片':['xls','xlsx'].includes(d.format)?'打印排版':'文档',pdf,!['xls','xlsx'].includes(d.format));mode('解析正文',text);
 }else if(['html','htm'].includes(d.format)){
  const source=async()=>{const r=await fetch(originalUrl);if(!r.ok)throw Error('网页源码读取失败');return r.text();};
  mode('网页',async still=>{const raw=await source();if(!still())return;const frame=make('iframe','material-html-frame');frame.title=d.name;frame.setAttribute('sandbox','allow-scripts');frame.referrerPolicy='no-referrer';frame.srcdoc=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"><meta name="viewport" content="width=device-width,initial-scale=1">`+raw;viewer.append(frame);},true);
  mode('源码',async still=>{const raw=await source();if(still())viewer.append(make('pre','material-source-preview',raw));});
 }else if(d.format==='tex'){
  mode('源码与 PDF',async still=>{
   if(sourceDraft===undefined){const response=await fetch(originalUrl);if(!response.ok)throw Error('源码读取失败');sourceDraft=await response.text();}if(!still())return;
   const split=make('div','material-tex-split'),editorPane=make('div','material-tex-editor'),editor=make('textarea');editor.value=sourceDraft;editor.spellcheck=false;editor.setAttribute('aria-label','LaTeX 源码');editor.oninput=()=>{sourceDraft=editor.value;};
   const output=make('div','material-tex-output'),actions=make('div','material-tex-actions'),status=make('span','','编辑后编译预览'),compile=button('编译预览',compileSource),download=button('下载编辑稿',()=>{const u=URL.createObjectURL(new Blob([editor.value],{type:'text/plain;charset=utf-8'})),a=make('a');a.href=u;a.download=d.name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);});actions.append(compile,download,status);editorPane.append(actions,editor);split.append(editorPane,output);viewer.append(split);
   let generation=0,pdfRelease=()=>{};release=()=>{generation++;pdfRelease();};
   async function compileSource(){
    const current=++generation;compile.disabled=true;status.textContent='正在编译…';
    try{let r=await request('/api/assistant/material/preview',{id:d.id,source:editor.value});while(still()&&current===generation&&r.status==='processing'){await delay(900);if(!still())return;r=await request(`/api/assistant/material/preview?id=${d.id}&revision=${r.revision}`);}if(!still()||current!==generation)return;if(r.status!=='ready')throw Error(r.error);pdfRelease();pdfRelease=await pdfViewer(output,baseUrl()+r.pdf_url,{alive:()=>still()&&current===generation});status.textContent='编译完成';}
    catch(e){if(still())status.textContent=e.message||'编译失败，源码已保留';}finally{if(still())compile.disabled=false;}
   }
   await compileSource();
  },true);
 }else if(d.format==='pdf'||d.kind==='image'){
  mode('原文件',async()=>{const el=make(d.format==='pdf'?'iframe':'img');el.src=originalUrl;el.title=d.name;el.alt=d.name;viewer.append(el);},true);mode('识别正文',text);
 }else mode('正文',text,true);
 return()=>{disposed=true;clear();};
}
