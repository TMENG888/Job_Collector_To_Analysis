export function fileAppearance(name){
 const ext=String(name||'').split('.').at(-1).toLowerCase();
 if(ext==='pdf')return {kind:'pdf',label:'PDF'};
 if(['doc','docx'].includes(ext))return {kind:'word',label:'W'};
 if(['xls','xlsx','csv'].includes(ext))return {kind:'sheet',label:'X'};
 if(['ppt','pptx'].includes(ext))return {kind:'slides',label:'P'};
 if(['html','htm'].includes(ext))return {kind:'web',label:'WEB'};
 if(ext==='tex')return {kind:'tex',label:'TeX'};
 if(['png','jpg','jpeg','webp','gif','bmp','tif','tiff'].includes(ext))return {kind:'image',label:''};
 return {kind:ext==='md'?'markdown':'text',label:ext==='md'?'MD':'TXT'};
}
export function fileIconMarkup(name){
 const {kind,label}=fileAppearance(name);
 return `<span class="material-type-icon material-type-${kind}" aria-hidden="true"><svg viewBox="0 0 32 38" fill="none"><path d="M5 1h15l10 10v23a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3Z" fill="currentColor" fill-opacity=".08" stroke="currentColor" stroke-width="1.5"/><path d="M20 1v8a2 2 0 0 0 2 2h8" stroke="currentColor" stroke-width="1.5"/>${kind==='image'?'<rect x="8" y="17" width="16" height="12" rx="2" stroke="currentColor" stroke-width="1.5"/><circle cx="13" cy="21" r="1.5" fill="currentColor"/><path d="m9 28 5-4 3 2 4-4 3 4" stroke="currentColor" stroke-width="1.5"/>':`<text x="16" y="26" text-anchor="middle" fill="currentColor" font-family="Arial,sans-serif" font-size="${label.length>1?'8':'14'}" font-weight="700">${label}</text>`}</svg></span>`;
}
export function fileIcon(name){const holder=document.createElement('span');holder.innerHTML=fileIconMarkup(name);return holder.firstElementChild;}
export function decorateFileLink(link,name){
 link.classList.add('material-file-link');link.replaceChildren(fileIcon(name));const label=document.createElement('span');label.className='material-link-name';label.textContent=name;link.append(label);
 const open=document.createElement('span');open.className='material-link-open';open.setAttribute('aria-hidden','true');open.innerHTML='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 4h6v6M20 4l-9 9M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>';link.append(open);
}
