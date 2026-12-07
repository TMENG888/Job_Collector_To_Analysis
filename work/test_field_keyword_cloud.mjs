import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFieldKeywordCloud,fieldCandidates,FIELD_KEYWORD_VERSION} from '../job_collector_ui/public/insight-field-keywords.js';
import {summarizeQuery} from './insight-query-store.mjs';
import {beginUserTask,rememberTaskEvidence,reusableTaskEvidence} from './assistant_user_tasks.mjs';
import {renderProfileCloud} from '../job_collector_ui/public/insight-profile-charts.js';
const publication={id:'g',role:'技术岗',version:'v',rules_hash:'r',revision:1};
const rows=[{key:'a',semantic_labeled:true,skills:['熟练掌握Python、Python3、C++、C#、Node.js；NLP与自然语言处理任选，JavaScript优先'],tasks:['负责数据清洗、接口开发和需求分析']},{key:'b',semantic_labeled:true,skills:['Python和NLP，熟悉Java而非JavaScript'],tasks:['编写分析报告，完成数据清洗']}];
test('symbols and aliases survive; substrings are not counted as separate skills',()=>{
 const c=buildFieldKeywordCloud(rows,'skills'),names=new Map(c.items.map(t=>[t.name,t]));
 for(const n of ['Python','C++','C#','Node.js','JavaScript','Java','NLP'])assert(names.has(n),n);
 assert.equal(names.get('Python').count,2);assert.equal(names.get('NLP').count,2);assert(!names.has('Python3'));
 assert.deepEqual(names.get('Python').aliases,['Python','Python3']);
 assert(!fieldCandidates('JavaScript与HTTPX','skills').some(t=>['Java','HTTP'].includes(t.name)));
 assert(c.items.every(t=>t.tfidf>0&&t.textrank>0&&t.keyword_score>0));
});
test('fields stay isolated, evidence remains literal, and duplicate job keys count once',()=>{
 const before=JSON.stringify(rows),skills=buildFieldKeywordCloud([...rows,rows[0]],'skills'),tasks=buildFieldKeywordCloud(rows,'tasks');
 assert.equal(skills.document_count,2);assert.equal(skills.items.find(t=>t.name==='Python').count,2);
 assert(!skills.items.some(t=>t.name==='数据清洗'));assert(!tasks.items.some(t=>t.name==='Python'));
 assert.equal(tasks.items.find(t=>t.name==='数据清洗').count,2);
 for(const [field,cloud] of [['skills',skills],['tasks',tasks]])for(const t of cloud.items)for(const e of t.evidence){assert(rows.find(r=>r.key===e.job_key)[field].includes(e.quote));assert(e.matched_terms.every(m=>rows.find(r=>r.key===e.job_key)[field].some(q=>q.includes(m))));}
 assert.equal(JSON.stringify(rows),before);
 assert.match(skills.items.find(t=>t.name==='NLP').evidence[0].quote,/任选/);
});
test('unknown technical terms remain discoverable, Chinese fragments and generic conditions are removed',()=>{
 const c=fieldCandidates('熟悉Zorblang、FooDB，具备良好沟通能力；本科以上。持续优化测试流程，负责优化模型性能。','skills');
 assert(c.some(t=>t.name==='ZORBLANG'));assert(c.some(t=>t.name==='FOODB'));
 assert(!c.some(t=>/化测试|化模型|本科|沟通|熟悉/.test(t.name)));
 assert.deepEqual(buildFieldKeywordCloud([{key:'x',skills:[]}],'skills').items,[]);
});
test('query integration versions keyword evidence; old sentence caches are invalidated',()=>{
 const q={id:'q',role:publication.role,metric:'skills',group:'none',filters:{},question:'技能'},e=summarizeQuery(rows,q,publication);
 assert.equal(e.provenance.keyword_version,FIELD_KEYWORD_VERSION);assert.equal(e.items.find(t=>t.name==='Python').count,2);
 const state={},run=beginUserTask(state,{message:'技能',queries:[q]});rememberTaskEvidence(state,run,[e],'turn');assert(reusableTaskEvidence(state,q,publication));
 for(const saved of Object.values(state.taskEvidence))delete saved.evidence.provenance.keyword_version;
 assert.equal(reusableTaskEvidence(state,q,publication),null);
 const salary=summarizeQuery(rows,{...q,metric:'salary'},publication);assert(!salary.provenance.keyword_version);
});
test('cloud weights use job counts, with escaped literal evidence',()=>{
 const html=renderProfileCloud([{name:'Python',count:2,keyword_score:100,rate:.5,evidence:[{quote:'Python <script> & 实践'}]},{name:'SQL',count:10,keyword_score:1}],'技能');
 assert.match(html,/2 条岗位/);assert.match(html,/原文：Python &lt;script&gt; &amp;/);assert(!html.includes('<script>'));assert.match(html,/tabindex="0"/);
});
