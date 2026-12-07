import {provinceName} from './insight-groups.js';
let geometry;
const money=n=>Number.isFinite(n)?`${n.toLocaleString('zh-CN',{maximumFractionDigits:2})}K/月`:'—';
function description(name,item){
  if(!item)return `${name}：本次样本暂无岗位`;
  return `${name}：${item.count} 条岗位；${item.salary_count>=5?`薪资 P25 ${money(item.p25_salary_k)}，中位数 ${money(item.median_salary_k)}，P75 ${money(item.p75_salary_k)}`:item.salary_count?`${item.salary_count===1?'样本':'平均'}月薪 ${money(item.average_salary_k)}`:'暂无有效薪资'}；最常见学历 ${(item.top_education||[]).join('、')||'未明确'}；有效薪资 ${item.salary_count||0} 条`;
}
export async function drawInlineProvinceMap(container,items){
  const d3=window.d3;if(!d3)return false;
  geometry??=fetch('/china-provinces.geojson').then(r=>{if(!r.ok)throw Error('地图边界读取失败');return r.json();}).catch(e=>{geometry=null;throw e;});
  const geo=structuredClone(await geometry);if(!container.isConnected)return false;
  const orient=rings=>rings.forEach((ring,i)=>{if((d3.geoArea({type:'Polygon',coordinates:[ring]})>2*Math.PI)===(i===0))ring.reverse();});
  const orientGeometry=g=>{if(g.type==='Polygon')orient(g.coordinates);else if(g.type==='MultiPolygon')g.coordinates.forEach(orient);else if(g.type==='GeometryCollection')g.geometries.forEach(orientGeometry);};geo.features.forEach(f=>orientGeometry(f.geometry));
  const lookup=new Map(items.map(i=>[i.name,i])),max=Math.max(1,...items.map(i=>i.count)),name=f=>provinceName(f.properties.name||''),width=680,height=400;
  const tooltip=document.createElement('p');tooltip.className='ai-map-tooltip';tooltip.hidden=true;tooltip.setAttribute('role','status');container.append(tooltip);
  const projection=d3.geoMercator().fitExtent([[12,12],[width-12,height-12]],geo),paths=d3.geoPath(projection);
  const svg=d3.select(container).append('svg').attr('viewBox',`0 0 ${width} ${height}`).attr('role','group').attr('aria-label','各省岗位样本分布；可用Tab查看各省数据');
  svg.selectAll('path').data(geo.features).join('path').attr('d',paths).attr('tabindex',0).attr('role','img').attr('aria-label',f=>description(name(f),lookup.get(name(f))))
    .style('fill',f=>lookup.get(name(f))?d3.interpolateGreens(.25+.65*lookup.get(name(f)).count/max):'#edf2ef').style('stroke','#fff').style('stroke-width',.6)
    .on('pointerenter focus click',(_event,f)=>{tooltip.textContent=description(name(f),lookup.get(name(f)));tooltip.hidden=false;}).on('pointerleave blur',()=>{tooltip.hidden=true;}).on('keydown',event=>{if(event.key==='Escape')tooltip.hidden=true;});
  const legend=document.createElement('p');legend.className='ai-map-legend';legend.textContent=`0 — ${max.toLocaleString()} 条`;container.append(legend);
  return true;
}
