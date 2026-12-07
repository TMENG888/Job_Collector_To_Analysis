import test from 'node:test';
import assert from 'node:assert/strict';
import {classifierTestMetrics,classifierMetricsHtml} from '../job_collector_ui/public/classifier-metrics.js';
import {queryRoleCatalog,renderCatalogAnswer,catalogAnswerContract} from './role-catalog-query.mjs';
test('final metrics use test only and derive accuracy and F1 from confusion counts, never F0.5',()=>{
 const m=classifierTestMetrics({test:{tp:38,tn:47,fp:9,fn:3,f05:.99},validation:{accuracy:1},metrics_basis:'Qwen proxy'});
 assert.equal(m.accuracy,85/97);assert.equal(m.precision,38/47);assert.equal(m.recall,38/41);assert.equal(m.f1,76/88);assert.equal(m.basis,'Qwen proxy');
 assert.match(classifierMetricsHtml(m),/准确率<\/dt><dd>87.6%/);assert.match(classifierMetricsHtml(m),/精确率<\/dt><dd>80.9%/);
 assert.equal(classifierTestMetrics({validation:{f1:1}}),null);
 assert.equal(classifierTestMetrics({test:{precision:.5,recall:.5}}).accuracy,null);
 assert.match(classifierMetricsHtml({split:'test',recall:0}),/召回率<\/dt><dd>0.0%/);
});
test('catalog provides rejected metrics without counting them as usable or querying their snapshots',async()=>{
 const metrics=classifierTestMetrics({test:{tp:38,tn:47,fp:9,fn:3},metrics_basis:'Qwen proxy'});
 const e=await queryRoleCatalog({resource:'classifiers',status:'trained_success',include_job_count:true},{catalog:async()=>({roles:[{role:'已合格',status:'ready',metrics},{role:'未合格',status:'rejected',metrics}]}),readiness:async({role})=>{assert.equal(role,'已合格');return {status:'ready',publication:{id:'s'}};},countJobs:async()=>12});
 assert.equal(e.classifier_count,1);assert.equal(e.candidates.length,1);assert.equal(e.inventory[0].test_accuracy,85/97);
 const r=e.candidates[0],id=r.classifier_id;
 const answer=renderCatalogAnswer({text:`召回率 {{${id}.test_recall}}，准确率 {{${id}.test_accuracy}}，F1 {{${id}.test_f1}}，精确率 {{${id}.test_precision}}。`,refs:[id]},e);
 assert.equal(answer.text,'召回率 92.7%，准确率 87.6%，F1 86.4%，精确率 80.9%。');
 assert.equal(catalogAnswerContract(e).context.candidates.length,1);
 assert.throws(()=>renderCatalogAnswer({text:`数量 {{${id}.job_count}}`,refs:[id]},e),/未知/);
 e.candidates[0].test_f1=null;
 assert.throws(()=>renderCatalogAnswer({text:`F1 {{${id}.test_f1}}`,refs:[id]},e),/未知/);
});
