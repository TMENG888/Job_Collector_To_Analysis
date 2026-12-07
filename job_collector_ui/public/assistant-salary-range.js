import {experienceGroups} from './job-dimensions.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number.isFinite(n)?n.toLocaleString('zh-CN',{maximumFractionDigits:2}):'—';
const palette=['#13796e','#7653ad','#b45b16','#2469a0','#ae4672','#58752a'];
const dashes=['','9 4','2 4','12 4 2 4','5 3','1 3'];
const names=experienceGroups.slice(0,5);
const valid=p=>p?.salary_count>=5&&[p.p25,p.median,p.p75].every(Number.isFinite)&&p.p25<=p.median&&p.median<=p.p75;
const point=(series,name)=>series.points.find(p=>p.name===name)||{name,count:0,salary_count:0};
const label=p=>`P25 ${valid(p)?fmt(p.p25):'—'} · 中位数 ${valid(p)?fmt(p.median):'—'} · P75 ${valid(p)?fmt(p.p75):'—'} K/月`;
export function mountSalaryRangeChart(root,block){
 const series=block.series||[],visible=new Set(series.map((_,i)=>i));let mode=block.axis==='experience'?'experience':'roles';
 root.classList.add('salary-range');
 root.innerHTML=`<div class="salary-range-toolbar"><div><p class="salary-range-scope">${esc(block.scope)}</p></div><label>横轴<select aria-label="薪资图横轴"><option value="experience">经验年限</option><option value="roles">岗位（整体）</option></select></label></div><div class="salary-range-legend" aria-label="岗位图例">${series.map((s,i)=>`<button type="button" data-series="${i}" aria-pressed="true"><svg width="28" height="12" aria-hidden="true"><line x1="0" y1="6" x2="28" y2="6" stroke="${palette[i%6]}" stroke-width="3" stroke-dasharray="${dashes[i%6]}"/></svg><span>${esc(s.role)}</span><small>${fmt(s.overall.salary_count)} 条薪资</small></button>`).join('')}</div><div class="salary-range-plot"></div><div class="salary-range-tooltip" role="status" aria-live="polite" hidden></div><details class="salary-range-data"><summary>查看分组数据</summary><div class="table-scroll"><table><caption class="sr-only">薪资经验分组明细</caption><thead><tr><th>岗位</th><th>经验档</th><th>有效薪资 / 岗位数</th><th>P25</th><th>中位数</th><th>P75</th><th>均值</th><th>日薪折算数</th></tr></thead><tbody>${series.flatMap(s=>[{name:'整体',...s.overall},...s.points].map(p=>`<tr><th scope="row">${esc(s.role)}</th><td>${esc(p.name)}</td><td>${fmt(p.salary_count)} / ${fmt(p.count)}</td><td>${valid(p)?fmt(p.p25):'—'}</td><td>${valid(p)?fmt(p.median):'—'}</td><td>${valid(p)?fmt(p.p75):'—'}</td><td>${p.salary_count>0&&p.salary_count<5?fmt(p.mean):'—'}</td><td>${fmt(p.converted_count)}</td></tr>`)).join('')}</tbody></table></div></details>`;
 const plot=root.querySelector('.salary-range-plot'),tooltip=root.querySelector('.salary-range-tooltip');
 const floating=document.createElement('div');floating.className='salary-range-floating salary-range-tooltip';floating.setAttribute('aria-hidden','true');floating.hidden=true;root.append(floating);
 function hideFloating(){floating.hidden=true;tooltip.hidden=true;tooltip.classList.remove('salary-range-screenreader');}
 function placeFloating(clientX,clientY){
  floating.innerHTML=tooltip.innerHTML;floating.hidden=false;tooltip.classList.add('salary-range-screenreader');
  const bounds=floating.getBoundingClientRect(),gap=16,edge=10;
  const left=clientX+gap+bounds.width<=window.innerWidth-edge?clientX+gap:clientX-gap-bounds.width;
  const top=clientY+gap+bounds.height<=window.innerHeight-edge?clientY+gap:clientY-gap-bounds.height;
  floating.style.left=`${Math.max(edge,Math.min(left,window.innerWidth-bounds.width-edge))}px`;
  floating.style.top=`${Math.max(edge,Math.min(top,window.innerHeight-bounds.height-edge))}px`;
 }
 root.querySelector('select').value=mode;
 function show(index){
  tooltip.hidden=false;
  const xnames=mode==='experience'?names:series.map(s=>s.role),title=xnames[index];
  const entries=series.flatMap((s,i)=>visible.has(i)&&(mode==='experience'||i===index)?[{s,i,p:mode==='experience'?point(s,title):s.overall}]:[]);
  tooltip.innerHTML=`<strong>${esc(title)}${mode==='roles'?' · 整体':''}</strong>${entries.length?entries.map(({s,i,p})=>`<div><i style="background:${palette[i%6]}" aria-hidden="true"></i><b>${esc(s.role)}</b><span>${esc(label(p))}</span><small>${fmt(p.salary_count)} 条样本</small></div>`).join(''):''}`;
  for(const line of plot.querySelectorAll('[data-guide]'))line.classList.toggle('active',Number(line.dataset.guide)===index);
 }
 function draw(){
  hideFloating();
  const xnames=mode==='experience'?names:series.map(s=>s.role),w=Math.max(820,xnames.length*145),h=350,l=mode==='roles'?135:58,r=mode==='roles'?135:30,t=25,b=58;
  const datasets=series.map((s,i)=>({s,i,points:mode==='experience'?names.map(name=>point(s,name)):series.map((_,j)=>j===i?s.overall:null)}));
  const values=datasets.flatMap(d=>d.points.filter(valid).map(p=>p.p75)),max=Math.max(5,Math.ceil(Math.max(0,...values)/5)*5),bottom=h-b;
  const x=i=>xnames.length===1?w/2:l+i*(w-l-r)/(xnames.length-1),y=v=>bottom-v/max*(bottom-t);
  const grid=Array.from({length:5},(_,i)=>{const n=max*i/4;return `<line x1="${l}" x2="${w-r}" y1="${y(n)}" y2="${y(n)}" class="range-grid"/><text x="${l-10}" y="${y(n)+4}" text-anchor="end">${fmt(n)}</text>`;}).join('');
  let fills='',lines='',points='';
  for(const {s,i,points:ps} of datasets){if(!visible.has(i))continue;const color=palette[i%6],segments=[];let run=[];
   ps.forEach((p,j)=>{if(valid(p))run.push({p,j});else if(run.length){segments.push(run);run=[];}});if(run.length)segments.push(run);
   for(const seg of segments){if(seg.length>=2&&mode==='experience'){
    fills+=`<polygon points="${[...seg.map(({p,j})=>`${x(j)},${y(p.p75)}`),...seg.toReversed().map(({p,j})=>`${x(j)},${y(p.p25)}`)].join(' ')}" fill="${color}" fill-opacity=".10"/>`;
    lines+=`<polyline class="salary-median-line" points="${seg.map(({p,j})=>`${x(j)},${y(p.median)}`).join(' ')}" stroke="${color}" stroke-width="2.5" stroke-dasharray="${dashes[i%6]}" fill="none"/>`;
   }
   for(const {p,j} of seg){const px=x(j),py=y(p.median);points+=`<g><line class="salary-iqr" x1="${px}" x2="${px}" y1="${y(p.p25)}" y2="${y(p.p75)}" stroke="${color}" stroke-width="${mode==='roles'?6:1.5}" opacity=".55"/><path d="M${px-5},${y(p.p25)}h10 M${px-5},${y(p.p75)}h10" stroke="${color}"/><${i%2?'rect':'circle'} ${i%2?`x="${px-4}" y="${py-4}" width="8" height="8" transform="rotate(45 ${px} ${py})"`:`cx="${px}" cy="${py}" r="4.5"`} fill="${color}" stroke="white" stroke-width="1.5"/></g>`;}
   }
  }
  const targets=xnames.map((name,j)=>{const left=j===0?l-15:(x(j-1)+x(j))/2,right=j===xnames.length-1?w-r+15:(x(j)+x(j+1))/2;return `<line data-guide="${j}" x1="${x(j)}" x2="${x(j)}" y1="${t}" y2="${bottom}" class="salary-range-guide"/><text x="${x(j)}" y="${bottom+27}" text-anchor="middle">${esc(name)}</text><rect class="salary-range-target" data-range-index="${j}" x="${left}" y="${t}" width="${right-left}" height="${bottom-t}" fill="transparent" tabindex="0" role="button" aria-label="查看${esc(name)}的薪资分位数与样本量"/>`;}).join('');
  plot.innerHTML=`<svg viewBox="0 0 ${w} ${h}" role="group" aria-label="${mode==='experience'?'各岗位按经验年限的薪资分位数':'各岗位整体薪资分位数'}，单位K每月"><text x="${l}" y="15">K/月</text>${grid}${fills}${lines}${points}${targets}</svg>`;
  const caption=root.closest('figure')?.querySelector('figcaption');if(caption)caption.textContent=mode==='experience'?'薪资与经验年限':'岗位薪资对比';
 }
 root.querySelector('select').addEventListener('change',e=>{mode=e.target.value;draw();});
 for(const button of root.querySelectorAll('[data-series]'))button.addEventListener('click',()=>{const i=Number(button.dataset.series);if(visible.has(i))visible.delete(i);else visible.add(i);button.setAttribute('aria-pressed',String(visible.has(i)));draw();});
 plot.addEventListener('pointermove',e=>{const target=e.target.closest('[data-range-index]');if(!target||e.pointerType==='touch')return;show(Number(target.dataset.rangeIndex));placeFloating(e.clientX,e.clientY);});
 plot.addEventListener('pointerleave',hideFloating);
 plot.addEventListener('click',e=>{const target=e.target.closest('[data-range-index]');if(target){hideFloating();show(Number(target.dataset.rangeIndex));if(e.pointerType==='mouse')placeFloating(e.clientX,e.clientY);}});
 plot.addEventListener('focusin',e=>{const target=e.target.closest('[data-range-index]');if(target){hideFloating();show(Number(target.dataset.rangeIndex));}});
 plot.addEventListener('keydown',e=>{if(e.key==='Escape')hideFloating();});
 plot.addEventListener('keydown',e=>{const target=e.target.closest('[data-range-index]');if(!target)return;const targets=[...plot.querySelectorAll('[data-range-index]')],i=Number(target.dataset.rangeIndex);if(['ArrowRight','ArrowLeft','Home','End'].includes(e.key)){e.preventDefault();targets[e.key==='Home'?0:e.key==='End'?targets.length-1:(i+(e.key==='ArrowRight'?1:-1)+targets.length)%targets.length].focus();}if(e.key==='Enter'||e.key===' '){e.preventDefault();show(i);}});
 draw();
}
