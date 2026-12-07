import test from 'node:test';
import assert from 'node:assert/strict';
import {metricTables,checkedTableBlocks,validateTableBlock} from './insight-markdown-tables.mjs';
const e=(id,role,n,filters={})=>({id,role,metric:'salary',filters,statistics:{count:n,salary_count:n,mean:n?4:null,p25:n>=5?10:null,median:n>=5?15:null,p75:n>=5?20:null}});
test('aggregate all salary rows, keep same scopes adjacent and preserve small and empty samples',()=>{
 const tables=metricTables([e('q1','A',10),e('q2','A',4,{experience:['在校/应届']}),e('q3','B',5),e('q4','B',0,{experience:['在校/应届']}),e('q5','B',1,{experience:['1年以内']})]);
 assert.equal(tables.length,1);assert.deepEqual(tables[0].refs,['q1','q3','q2','q4','q5']);
 assert.match(tables[0].markdown,/A \| 在校\/应届 \| 4 \| — \| — \| — \| 4/);
 assert.match(tables[0].markdown,/B \| 在校\/应届 \| 0 \| — \| — \| — \| —/);
 assert.match(tables[0].markdown,/4（单条）/);
 assert.deepEqual(metricTables([e('q1','A',5)]),[]);
});
test('accept model Markdown only with complete exact cells; restore wrong numbers or missing rows',()=>{
 const evidence=[e('q1','A',4),e('q2','B',10)],tables=metricTables(evidence);
 const good=checkedTableBlocks(tables,[{id:'salary',markdown:tables[0].markdown}])[0];
 assert.equal(good.table_source,'model');validateTableBlock(good,evidence);
 for(const bad of [tables[0].markdown.replace('| 4 |','| 1 |'),tables[0].markdown.split('\n').slice(0,-1).join('\n'),'junk']){
   const fixed=checkedTableBlocks(tables,[{id:'salary',markdown:bad}])[0];
   assert.equal(fixed.table_source,'verified_fallback');validateTableBlock(fixed,evidence);
 }
 assert.throws(()=>validateTableBlock({...good,text:good.text.replace('| 4 |','| 999 |')},evidence),/不一致/);
});
test('count tables stay separate from salaries and Markdown data cannot inject rows',()=>{
 const tables=metricTables([{...e('q1','A|<x>',4),metric:'count'},{...e('q2','B',0),metric:'count'}]);
 assert.equal(tables[0].id,'count');assert.match(tables[0].markdown,/A&#124;&lt;x&gt;/);
});
