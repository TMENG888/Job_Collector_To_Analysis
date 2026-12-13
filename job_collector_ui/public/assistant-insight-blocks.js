import {drawInlineProvinceMap} from './assistant-insight-map.js';
import {renderProfileCloud} from './insight-profile-charts.js';
import {mountSalaryRangeChart} from './assistant-salary-range.js';
import {scopedCompanyChart} from './insight-company-title.js';
// Fixed components only. Model-provided HTML, SVG and scripts are never used.
export function renderInsightBlocks(root,blocks,{markdown,sources=[],evidence=[],prefix=''}){
  root.replaceChildren();root.classList.add('assistant-inline-answer');
  for(const savedBlock of blocks){
    const block=scopedCompanyChart(savedBlock,evidence);
    if(block.type==='text'){
      const section=document.createElement('div');markdown(section,String(block.text||''),sources,prefix);
      const items=[...section.querySelectorAll(':scope > ol > li')];
      for(const followup of block.interview_followups||[]){
        if(!Number.isInteger(followup.after)||followup.after<1||typeof followup.text!=='string')continue;
        const details=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('div');
        details.className='interview-followups';summary.textContent=`第 ${followup.after} 题的相关问法与追问`;
        markdown(body,followup.text,sources,prefix);details.append(summary,body);
        (items[followup.after-1]||section).append(details);
      }
      root.append(section);continue;
    }
    // Provenance remains in the saved turn for validation and diagnostics.
    if(block.type==='provenance')continue;
    if(block.type==='salary_chart'){
      const figure=document.createElement('figure'),caption=document.createElement('figcaption'),chart=document.createElement('div');figure.className='ai-inline-figure';caption.textContent=block.title;figure.append(caption,chart);root.append(figure);mountSalaryRangeChart(chart,block);continue;
    }
    if(block.type==='metrics'){
      // Historical turns already contain these values in the referenced Markdown paragraph.
      if(!blocks.some(b=>b.type==='text'&&b.ref&&b.ref===block.ref)){
        const section=document.createElement('div');
        markdown(section,(block.values||[]).map(v=>`${v.name}：**${Number(v.value).toLocaleString('zh-CN',{maximumFractionDigits:2})} ${block.unit||''}**`).join(' · '),sources,prefix);
        root.append(section);
      }
      continue;
    }
    if(block.type!=='chart')continue;
    const figure=document.createElement('figure'),caption=document.createElement('figcaption');figure.className='ai-inline-figure';caption.textContent=String(block.title||'');figure.append(caption);
      const items=(block.items||[]).filter(x=>typeof x.name==='string'&&Number.isFinite(x.count)&&x.count>=0).slice(0,block.view==='wordcloud'?30:50),max=Math.max(1,...items.map(x=>x.count));
      const bars=document.createElement('div');bars.className='ai-inline-bars';bars.setAttribute('role','list');bars.setAttribute('aria-label',block.title);
      for(const item of items){const row=document.createElement('div'),name=document.createElement('span'),track=document.createElement('span'),fill=document.createElement('span'),count=document.createElement('b');row.className='ai-inline-bar';row.setAttribute('role','listitem');name.className='ai-bar-name';name.textContent=item.name;track.className='ai-bar-track';fill.style.width=`${item.count/max*100}%`;track.append(fill);count.textContent=item.count.toLocaleString();row.title=`${item.name}：${count.textContent} ${block.unit||'条'}`;row.append(name,track,count);bars.append(row);}figure.append(bars);
      if(block.view==='province_map'){const map=document.createElement('div');map.className='ai-inline-map';figure.insertBefore(map,bars);void drawInlineProvinceMap(map,items).then(ready=>{if(ready)bars.hidden=true;}).catch(()=>map.remove());}
      if(block.view==='wordcloud'){const cloud=document.createElement('div');cloud.className='ai-inline-cloud';cloud.innerHTML=renderProfileCloud(items,block.title);figure.insertBefore(cloud,bars);bars.hidden=true;}
    root.append(figure);
  }
}
