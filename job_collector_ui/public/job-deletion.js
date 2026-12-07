const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function jobDeletionControl(source){
 return /^K[a-f0-9]{24}$/.test(source.key||'')?`<div class="cw-job-deletion" data-job-delete-key="${escape(source.key)}"><button type="button" class="ghost" data-job-delete>删除已下线岗位</button><div data-job-delete-message aria-live="polite"></div></div>`:'';
}
export function installJobDeletion({body,request,onDeleted}){
 body.addEventListener('click',async e=>{
  const button=e.target.closest('[data-job-delete],[data-job-delete-confirm],[data-job-delete-cancel]');if(!button)return;
  const root=button.closest('[data-job-delete-key]'),message=root.querySelector('[data-job-delete-message]'),key=root.dataset.jobDeleteKey;
  if(root.dataset.busy==='true')return;
  if(button.hasAttribute('data-job-delete-cancel')){message.replaceChildren();return;}
  root.dataset.busy='true';button.disabled=true;
  try{
   if(button.hasAttribute('data-job-delete')){
    const job=await request('/api/knowledge/jobs/delete?key='+encodeURIComponent(key));
    if(job.deleted&&job.status==='deleted'){onDeleted(key);return;}
    root.dataset.contentHash=job.content_hash||'';
    message.innerHTML=`<p>${job.deleted?'此岗位已停止使用，继续清理剩余数据？':`确认删除「${escape(job.title)}」${job.company?`（${escape(job.company)}）`:''}？`}</p><p>删除岗位原文及关联查询数据，后续分析和推荐不再使用。此操作不可撤销。</p><div class="cw-inline-actions"><button type="button" class="danger" data-job-delete-confirm>${job.deleted?'重试清理':'确认删除'}</button><button type="button" class="ghost" data-job-delete-cancel>取消</button></div>`;
    message.querySelector('[data-job-delete-cancel]').focus();
   }else{
    button.textContent='正在删除…';
    message.querySelectorAll('button').forEach(b=>b.disabled=true);
    const result=await request('/api/knowledge/jobs/delete',{key,content_hash:root.dataset.contentHash,confirmed:true});
    if(result.status!=='deleted')throw Error(result.error||'关联数据清理尚未完成，请重试');
    onDeleted(key);
   }
  }catch(error){message.replaceChildren();const p=document.createElement('p');p.setAttribute('role','alert');p.textContent=error.message;message.append(p);}
  finally{root.dataset.busy='false';button.disabled=false;}
 });
}
