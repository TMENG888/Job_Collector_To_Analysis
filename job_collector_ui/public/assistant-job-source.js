import {jobDeletionControl} from './job-deletion.js';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const text=value=>typeof value==='string'?value.trim():'';
export function jobSourcePresentation(source={}){
  const title=text(source.title)||text(source.job_name)||text(source.job_title)||'岗位名称未提供';
  const quote=text(source.quote)||text(source.description)||text(source.job_description);
  const citation=text(source.citation),row=Number(source.row_no);
  const provenance=source.knowledge||source.key?'岗位库记录':Number.isSafeInteger(row)&&row>0?`原文件第${row}行`:'';
  const skills=Array.isArray(source.skills)?source.skills.map(s=>typeof s==='string'?s:s?.name||s?.text||'').filter(Boolean):[];
  let url='';try{const u=new URL(source.url);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)url=u.href;}catch{}
  return {title,quote,citation,provenance,skills,url};
}
export function renderJobSource(source,{index=0,anchor='',position,salaryLabel='',fitNote='',panel=false}={}){
  const s=jobSourcePresentation(source);
  if(panel)s.quote=text(source.description)||text(source.job_description)||s.quote;
  const excerpt=s.quote.length>280?s.quote.slice(0,280)+'…':s.quote;
  const sourceLabel=[`证据 ${index+1}`,position?`第${position}个岗位`:'',s.citation?`[${s.citation}]`:'',s.provenance].filter(Boolean).join(' · ');
  const quote=s.quote?panel?`<details class="assistant-source-excerpt" ${index===0?'open':''}><summary>查看完整岗位描述</summary><div class="assistant-source-full">${escape(s.quote)}</div></details>`:`<div class="assistant-source-excerpt"><small>岗位原文${s.quote.length>280?'节选':''}</small><blockquote>${escape(excerpt)}</blockquote>${s.quote.length>280?`<details><summary>展开完整岗位原文</summary><p class="assistant-source-full">${escape(s.quote)}</p></details>`:''}</div>`:'<p class="assistant-muted">暂无岗位正文，可打开原始岗位查看。</p>';
  if(panel){
    const matches=source.verification?.matches||[],gaps=source.verification?.gaps||[];
    const fit=source.fit;
    const notes=matches.length||gaps.length?`${matches.length?`<p><strong>与你的对应点</strong></p><ul>${matches.map(m=>`<li>${escape(m.skill)}</li>`).join('')}</ul>`:''}${gaps.length?`<p><strong>待确认</strong></p><ul>${gaps.map(g=>`<li>${escape(g.text)}</li>`).join('')}</ul>`:''}`:fit?`<p>${escape(fit.label)} · ${escape([...(fit.reasons||[]),...(fit.checks||[])].join('；'))}</p>`:'';
    return `<article class="assistant-job cw-recommended-job" tabindex="-1"><small>${escape([source.role,sourceLabel].filter(Boolean).join(' · '))}</small><h3>${escape(s.title)}</h3><p>${escape([source.company,source.city,source.platform].filter(Boolean).join(' · '))}</p><div class="assistant-job-facts"><span>${escape(source.experience||'经验未明确')}</span><span>${escape(source.education||'学历未明确')}</span><b>${escape(salaryLabel||source.salary_raw||source.salary||'薪资未注明')}</b></div>${s.url?`<div class="cw-job-links"><a href="${escape(s.url)}" data-job-source-url="${escape(s.url)}" data-job-source-title="${escape(s.title)}">右侧查看招聘原页 ↗</a></div>`:''}${quote}${notes?`<details class="cw-job-fit"><summary>查看匹配依据</summary>${notes}</details>`:''}${jobDeletionControl(source)}</article>`;
  }
  return `<article class="assistant-job" id="${escape(anchor)}" tabindex="-1"><div class="assistant-job-head"><div><small>${escape(sourceLabel)}</small><h3>${escape(s.title)}</h3><p>${escape([source.company,source.city,source.platform].filter(Boolean).join(' · '))}</p></div></div><div class="assistant-job-facts"><span>${escape(source.experience||'经验未明确')}</span><span>${escape(source.education||'学历未明确')}</span><b>${escape(salaryLabel)}</b></div>${fitNote}<p>技术：${escape(s.skills.join('、')||'未提取')}</p>${source.coverage!=null?`<p>技术标签覆盖 ${(source.coverage*100).toFixed(0)}%（非录用概率）<br>未提及／待确认：${escape((source.not_mentioned_skills||[]).join('、')||'暂无')}</p>`:''}${quote}${s.url?`<a href="${escape(s.url)}" data-job-source-url="${escape(s.url)}" data-job-source-title="${escape(s.title)}" aria-label="在右侧查看原始岗位：${escape(s.title)}">查看线上岗位 ↗</a>`:''}</article>`;
}
