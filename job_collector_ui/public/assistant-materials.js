import {fileIcon,decorateFileLink} from './material-file-icons.js';
import {mountRichPreview} from './material-rich-preview.js?v=20261204-preview1';
const idPattern=/^[a-f0-9]{64}$/;
export function bindMaterialReferences(root,documents=[]){
 const map=new Map(documents.map(d=>[d.id,d]));
 for(const a of root.querySelectorAll('a[href^="#material-"]')){
  const id=a.getAttribute('href').slice(10),d=map.get(id);
  if(!idPattern.test(id)||!d){a.replaceWith(...a.childNodes);continue;}
  a.dataset.materialId=id;a.title=d.storage_path||d.name;a.classList.add('assistant-material-link');
  decorateFileLink(a,d.name);
 }
 if(documents.length&&!root.querySelector('[data-material-id]')){
  const list=document.createElement('ul');for(const d of documents){const li=document.createElement('li'),a=document.createElement('a');a.href='#material-'+d.id;a.dataset.materialId=d.id;a.title=d.storage_path;decorateFileLink(a,d.name);li.append(a);list.append(li);}root.append(list);
 }
}
export function installMaterialPanel({request,baseUrl=()=>'',anchor,workspaceHost=null}){
 if(document.querySelector('#assistantMaterialPanel'))return;
 for(const href of ['/assistant-materials.css?v=20261209-material-navigation','/vendor/pdfjs/pdf_viewer.css']){const css=document.createElement('link');css.rel='stylesheet';css.href=href;document.head.append(css);}
 const panel=document.createElement(workspaceHost?'section':'dialog');panel.id='assistantMaterialPanel';panel.className='assistant-material-panel';panel.setAttribute('aria-labelledby','materialPanelTitle');
 panel.innerHTML='<header><button type="button" data-material-back class="ghost" hidden>← 返回资料列表</button><h2 id="materialPanelTitle">已上传资料</h2><button type="button" data-material-expand class="ghost" aria-label="展开资料预览" aria-pressed="false">展开</button><button type="button" data-material-close aria-label="关闭资料预览" class="ghost">关闭</button></header><div class="material-panel-body"></div>';
 if(workspaceHost){panel.classList.add('material-panel-docked');panel.querySelector('[data-material-expand]').hidden=true;panel.querySelector('[data-material-close]').hidden=true;}else document.body.append(panel);const content=panel.querySelector('.material-panel-body'),title=panel.querySelector('h2');let generation=0,returnFocus,query='',disposePreview=()=>{};
 panel.querySelector('[data-material-expand]').onclick=e=>{const wide=panel.classList.toggle('material-panel-wide');e.currentTarget.setAttribute('aria-pressed',String(wide));e.currentTarget.textContent=wide?'收起':'展开';document.body.classList.toggle('material-panel-expanded',wide);};
 const open=()=>{if(workspaceHost){returnFocus=document.activeElement;workspaceHost.openMaterialPanel(panel);return;}if(!panel.open){returnFocus=document.activeElement;panel.show();document.body.classList.add('material-panel-open');panel.querySelector('[data-material-close]').focus();}};
 const close=()=>{generation++;disposePreview();content.onscroll=null;if(workspaceHost)workspaceHost.closeMaterialPanel();else panel.close();content.replaceChildren();document.body.classList.remove('material-panel-open','material-panel-expanded');panel.classList.remove('material-panel-wide');panel.querySelector('[data-material-expand]').textContent='展开';panel.querySelector('[data-material-expand]').setAttribute('aria-pressed','false');if(returnFocus?.isConnected)returnFocus.focus();};
 panel.querySelector('[data-material-close]').onclick=close;
 panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();close();}});
 panel.addEventListener('cancel',e=>{e.preventDefault();close();});
 const fail=e=>{const p=document.createElement('p');p.className='material-error';p.textContent=e.message||'资料读取失败';content.replaceChildren(p);};
 const url=(id,download=false)=>baseUrl()+`/api/assistant/material/file?id=${id}${download?'&download=1':''}`;
 async function view(id){
  if(!idPattern.test(id))return;open();disposePreview();content.onscroll=null;content.classList.add('material-preview-body');const token=++generation;panel.querySelector('header').hidden=false;panel.querySelector('[data-material-back]').hidden=false;title.textContent='正在读取资料';content.textContent='正在加载…';
  try{const d=await request(`/api/assistant/material?id=${id}`);if(token!==generation)return;
   title.replaceChildren(fileIcon(d.name),document.createTextNode(d.name));title.title=d.storage_path;content.replaceChildren();
   const info=document.createElement('div');info.className='material-file-info';
   const meta=document.createElement('p');meta.className='material-file-meta';meta.textContent=`${d.format.toUpperCase()} · ${Math.ceil(d.bytes/1024)} KB · ${new Date(d.uploaded_at).toLocaleString('zh-CN')} 上传`;
   const download=document.createElement('a');download.href=url(id,true);download.download=d.name;download.textContent='下载原文件';download.className='assistant-material-link';
   info.title=d.storage_path;info.append(meta,download);content.append(info);
   const tabs=document.createElement('div');tabs.className='material-preview-tabs';const viewer=document.createElement('div');viewer.className='material-file-viewer';
   content.append(tabs,viewer);disposePreview=await mountRichPreview({viewer,tabs,document:d,request,baseUrl,isCurrent:()=>token===generation});
  }catch(e){if(token===generation)fail(e);}
 }
 async function library(){
  open();disposePreview();content.classList.remove('material-preview-body');content.onscroll=null;const token=++generation;panel.querySelector('header').hidden=!!workspaceHost;panel.querySelector('[data-material-back]').hidden=true;title.textContent='已上传资料';title.removeAttribute('title');content.replaceChildren();content.scrollTop=0;
  const form=document.createElement('form');form.className='material-search';const label=document.createElement('label');label.textContent='检索文件名或正文';const input=document.createElement('input');input.type='search';input.value=query;input.placeholder='输入文件名或关键词';label.append(input);const submit=document.createElement('button');submit.type='submit';submit.textContent='搜索';submit.className='secondary';form.append(label,submit);form.onsubmit=e=>{e.preventDefault();query=input.value;library();};content.append(form);
  const list=document.createElement('ul');list.className='material-library-list';content.append(list);
  const status=document.createElement('p');status.className='material-file-meta';status.setAttribute('role','status');content.append(status);
  const seen=new Set(),searchQuery=query;let offset=0,loading=false,hasMore=true;
  const nearEnd=()=>content.scrollHeight-content.scrollTop-content.clientHeight<180;
  async function loadMore(){
   if(loading||!hasMore||token!==generation)return;
   loading=true;status.hidden=false;status.textContent='正在加载…';
   try{
    const result=await request(`/api/assistant/materials?query=${encodeURIComponent(searchQuery)}&offset=${offset}`);if(token!==generation)return;
    for(const d of result.items){if(seen.has(d.id))continue;seen.add(d.id);const li=document.createElement('li'),b=document.createElement('button');b.type='button';b.dataset.materialId=d.id;b.title=d.storage_path;b.className='material-library-item';const details=document.createElement('div');details.className='material-library-details';const name=document.createElement('strong');name.textContent=d.name;const info=document.createElement('span');info.textContent=`${d.format.toUpperCase()} · ${Math.ceil(d.bytes/1024)} KB · ${new Date(d.uploaded_at).toLocaleDateString('zh-CN')}`;details.append(name,info);b.append(fileIcon(d.name),details);li.append(b);list.append(li);}
    offset+=result.items.length;hasMore=!!result.has_more&&result.items.length>0;
    status.textContent=seen.size?'':searchQuery?'没有找到相关资料':'暂时没有上传资料';status.hidden=seen.size>0;
    if(hasMore)requestAnimationFrame(()=>{if(nearEnd())loadMore();});
   }catch(e){if(token===generation){status.hidden=false;status.textContent='加载未完成，继续滚动重试。';}}
   finally{loading=false;}
  }
  content.onscroll=()=>{if(nearEnd())loadMore();};await loadMore();
 }
 panel.querySelector('[data-material-back]').onclick=()=>library();
 document.addEventListener('click',e=>{const t=e.target.closest('[data-material-id]');if(!t)return;e.preventDefault();view(t.dataset.materialId);});
 const button=document.createElement('button');button.type='button';button.className='ghost assistant-material-library-open';button.textContent='资料库';button.title='检索和查看已归档的上传资料';button.onclick=()=>{query='';library();};anchor?.before(button);
}
