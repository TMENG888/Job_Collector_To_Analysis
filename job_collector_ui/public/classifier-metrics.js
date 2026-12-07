const metricKeys=[['recall','召回率'],['accuracy','准确率'],['f1','F1'],['precision','精确率']];
const ratio=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1?v:null;
export function classifierTestMetrics(evaluation){
  const t=evaluation?.test;if(!t)return null;
  const count=k=>Number.isSafeInteger(t[k])&&t[k]>=0?t[k]:null;
  const tp=count('tp'),tn=count('tn'),fp=count('fp'),fn=count('fn');
  const complete=[tp,tn,fp,fn].every(v=>v!==null),total=complete?tp+tn+fp+fn:null;
  const divide=(a,b)=>b>0?a/b:null;
  return {split:'test',n:count('n')??total,accuracy:ratio(t.accuracy)??(complete?divide(tp+tn,total):null),
    precision:ratio(t.precision)??(complete?divide(tp,tp+fp):null),recall:ratio(t.recall)??(complete?divide(tp,tp+fn):null),
    f1:ratio(t.f1)??(complete?divide(2*tp,2*tp+fp+fn):null),
    basis:evaluation.metrics_basis||evaluation.annotation||null,version:evaluation.version||null};
}
export const metricPercent=value=>ratio(value)==null?'暂无':`${(value*100).toFixed(1)}%`;
export function classifierMetricsHtml(metrics,{compact=false}={}){
  if(!metrics||metrics.split!=='test')return '<p class="classifier-metrics-empty">暂无测试集指标</p>';
  if(compact)return `<small class="classifier-metrics-compact">测试集 · ${metricKeys.map(([key,label])=>`${label} ${metricPercent(metrics[key])}`).join(' · ')}</small>`;
  return `<section class="classifier-metrics" aria-label="分类器测试集评测"><h4>测试集评测</h4><dl class="cw-detail-facts">${metricKeys.map(([key,label])=>`<div><dt>${label}</dt><dd>${metricPercent(metrics[key])}</dd></div>`).join('')}</dl></section>`;
}
