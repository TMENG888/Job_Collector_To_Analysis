import test from 'node:test';
import assert from 'node:assert/strict';
import {renderConsultationAnswer} from './consultation-answer.mjs';
import {evidenceBlocks,validateInsightResponse} from './insight-query-agent.mjs';
const evidence=['甲方向','乙方向','丙方向'].map((role,i)=>({id:'q'+(i+1),role,metric:'tasks',keyword_view:'wordcloud',question:'职责',filters:{},statistics:{count:8,tagged_count:8},items:[{name:'需求分析',count:5,evidence:[{quote:'负责需求分析'}]}],provenance:{revision:'v',prepared_at:'2026-12-05'}}));
const text={type:'text',text:'几个方向的工作重点不同。',refs:['q1','q2','q3']};
test('text-only composition retains every nonempty duties cloud with role and scope labels',()=>{
 const blocks=renderConsultationAnswer({blocks:[text]},{plan:{},evidence});
 assert.deepEqual(blocks.filter(b=>b.type==='selected_chart').map(b=>b.ref),['q1','q2','q3']);
 const rendered=blocks.flatMap(b=>b.type==='selected_chart'?evidenceBlocks([evidence.find(e=>e.id===b.ref)]).filter(x=>x.type==='chart'):[b]);
 validateInsightResponse({blocks:rendered,evidence});
 assert.deepEqual(rendered.filter(b=>b.type==='chart').map(b=>b.title),['甲方向 · 全国 · 职责关键词','乙方向 · 全国 · 职责关键词','丙方向 · 全国 · 职责关键词']);
});
test('explicit charts are not duplicated; skills are included, empty/nonsemantic evidence is not',()=>{
 const rows=[{...evidence[0],metric:'skills'}, {...evidence[1],items:[]},{...evidence[2],metric:'companies'}];
 const blocks=renderConsultationAnswer({blocks:[text,{type:'chart',ref:'q1'},{type:'chart',ref:'q1'}]},{plan:{},evidence:rows});
 assert.deepEqual(blocks.filter(b=>b.type==='selected_chart').map(b=>b.ref),['q1']);
 assert.equal(renderConsultationAnswer({blocks:[{...text,refs:[]}]},{plan:{},evidence:[]}).length,1);
});
test('keyword numeric references support names containing dots and reject invented fields/counts',()=>{
 const rows=[{...evidence[0],items:[{name:'Node.js',count:3}]}];
 const render=body=>renderConsultationAnswer({blocks:[{type:'text',text:body,refs:['q1']}]},{plan:{},evidence:rows})[0].text;
 assert.equal(render('{{q1.items.Node.js.count}} / {{q1.group.Node.js.count}} / {{q1.items.0.count}}'),'3 / 3 / 3');
 assert.throws(()=>render('{{q1.items.Node.js.tagged_count}}'),/不是tagged_count/);
 assert.throws(()=>render('{{q1.items.Missing.count}}'),/数字引用不存在/);
});
