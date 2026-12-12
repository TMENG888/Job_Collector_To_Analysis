import test from 'node:test';
import assert from 'node:assert/strict';
import {searchFieldKeywords,validateKeywordSearch,KEYWORD_SEARCH_VERSION} from './insight-keyword-search.mjs';
import {summarizeQuery} from './insight-query-store.mjs';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {queryIdentity,queryOutcome,beginUserTask,rememberTaskEvidence,reusableTaskEvidence} from './assistant_user_tasks.mjs';
import {renderConsultationAnswer,answerEvidenceBrief} from './consultation-answer.mjs';
import {evidenceBlocks} from './insight-query-agent.mjs';
import fs from 'node:fs/promises';
import {createTaskQueryAgent} from './insight-task-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {consultationRoleId} from './consultation-role-options.mjs';
const publication={id:'g',role:'工程方向',version:'v',rules_hash:'r',revision:1,created:'2026-12-11'};
const plan=q=>({version:2,role:publication.role,followup:false,queries:[q],background:[]});
const query=search=>validateQueryPlan(plan({id:'q1',role:publication.role,question:'技术咨询',metric:'skills',group:'none',filters:{},keyword_view:'text',...(search?{keyword_search:search}:{})})).queries[0];
const catalog=[{name:'FastAPI',aliases:['fastapi'],count:365,evidence:[{quote:'熟悉 FastAPI 服务开发'}]},{name:'Flask',aliases:[],count:187},{name:'Spring Boot',aliases:['SpringBoot'],count:359},{name:'FastAPITools',aliases:[],count:2}];
test('complete catalog search preserves exact counts, aliases, and fuzzy candidate identity',()=>{
 assert.deepEqual(searchFieldKeywords(catalog,{terms:['FAST_API']}).items.map(x=>[x.name,x.count]),[['FastAPI',365]]);
 assert.equal(searchFieldKeywords(catalog,{terms:['SpringBoot']}).items[0].name,'Spring Boot');
 const typo=searchFieldKeywords(catalog,{terms:['FastAP']}).items.find(x=>x.name==='FastAPI');assert(typo);assert.notEqual(typo.matches[0].kind,'exact_or_alias');assert.equal(typo.count,365);
 assert.equal(searchFieldKeywords(catalog,{terms:['FastAPI','fastapi']}).items.length,1);
 assert.deepEqual(searchFieldKeywords(catalog,{terms:['NoSuchLibrary']}).unmatched_terms,['NoSuchLibrary']);
});
test('pagination can reach every extracted keyword; page completeness is explicit',()=>{
 const first=searchFieldKeywords(catalog,{limit:2}),second=searchFieldKeywords(catalog,{offset:2,limit:2});assert(first.has_more);assert(!second.has_more);assert.equal(first.catalog_size,4);assert.deepEqual([...first.items,...second.items].map(x=>x.name),catalog.map(x=>x.name));
 for(const input of [{terms:['']},{terms:['x'],limit:101},{offset:-1},{focus:'局部能力'},{terms:['x'],sql:'DROP'}])assert.throws(()=>validateKeywordSearch(input));
});
test('technology categories separate service frameworks from agent frameworks without routing user text',()=>{
 const terms=[...catalog,{name:'LangChain',count:1004},{name:'Python',count:2846},{name:'CustomUnknown',count:1}];
 const web=searchFieldKeywords(terms,{focus:'服务接口框架',categories:['web_framework']});
 assert.deepEqual(web.items.map(x=>x.name),['FastAPI','Flask','Spring Boot']);assert.equal(web.coverage,'registered_categories_of_extracted_terms');assert(web.unclassified_catalog_size>0);
 assert.equal(searchFieldKeywords(terms,{terms:['LangChain'],categories:['web_framework']}).items.length,0);
 assert.equal(searchFieldKeywords(terms,{terms:['CustomUnknown']}).items[0].count,1);
 assert.throws(()=>validateKeywordSearch({categories:['invented_category']}));
});
test('numeric evidence references accept unique case aliases but reject ambiguous or fuzzy names',()=>{
 const q=query({terms:['Celery']}),e={...q,statistics:{count:20},items:[],keyword_result:{items:[{name:'CELERY',aliases:['celery'],count:7}]}};
 const render=name=>renderConsultationAnswer({blocks:[{type:'text',text:'覆盖 {{q1.group.'+name+'.count}} 条。',refs:['q1']}]},{plan:plan(q),evidence:[e]});
 assert.match(render('Celery')[0].text,/7 条/);assert.throws(()=>render('Celeryy'));
 e.keyword_result.items.push({name:'Another',aliases:['Celery'],count:9});assert.throws(()=>render('Celery'));
});
test('a keyword outside cloud selection is available to prose and numeric references',()=>{
 const frequent=Array.from({length:40},(_,i)=>'Technology'+i).join(' ');
 const rows=Array.from({length:10},(_,i)=>({key:String(i),skills:[frequent],semantic_labeled:true}));
 rows.push({key:'last',skills:['FastAPI'],semantic_labeled:true});
 const q=query({focus:'接口框架',terms:['FastAPI']}),e=summarizeQuery(rows,q,publication);
 const overview=summarizeQuery(rows,query(),publication);assert.equal(overview.items.length,30);assert(!overview.items.some(x=>x.name==='FastAPI'));
 assert.equal(e.keyword_result.items[0].name,'FastAPI');assert.equal(e.keyword_result.items[0].count,1);
 const brief=answerEvidenceBrief([e]);assert.equal(brief.query_results[0].items[0].name,'FastAPI');
 const blocks=renderConsultationAnswer({blocks:[{type:'text',text:'FastAPI 在 {{q1.group.FastAPI.count}} 条岗位中出现。',refs:['q1']},{type:'chart',ref:'q1'}]},{plan:plan(q),evidence:[e]});assert.equal(blocks.length,1);assert.match(blocks[0].text,/1 条/);
 assert(!evidenceBlocks([e]).some(b=>b.type==='chart'));assert.match(evidenceBlocks([e])[0].text,/FastAPI/);
});
test('focus controls chart authorization without reading user keywords',()=>{
 const q=query({focus:'特定层次',terms:['Flask']});assert.throws(()=>validateQueryPlan(plan({...q,keyword_view:'wordcloud'})),/explicit_request/);
 const explicit=validateQueryPlan(plan({...q,keyword_view:'wordcloud',keyword_chart_requested:true})).queries[0];assert.equal(explicit.keyword_view,'wordcloud');
 const overview={...query(),keyword_view:'wordcloud'};assert.equal(validateQueryPlan(plan(overview)).queries[0].keyword_view,'wordcloud');
});
test('query identity distinguishes specific searches and cache enforces scope and publication',()=>{
 const q=query({focus:'接口',terms:['FastAPI']}),other=query({focus:'接口',terms:['Flask']}),e=summarizeQuery([{key:'a',skills:['FastAPI'],semantic_labeled:true}],q,publication),state={};
 const run=beginUserTask(state,{message:'咨询',queries:[q]});rememberTaskEvidence(state,run,[e],'t');
 assert.notEqual(queryIdentity(q),queryIdentity(other));assert.equal(reusableTaskEvidence(state,other,publication),null);assert(reusableTaskEvidence(state,q,publication));assert.equal(reusableTaskEvidence(state,q,{...publication,version:'next'}),null);assert.equal(reusableTaskEvidence(state,{...q,filters:{city:['广州']}},publication),null);
 assert.equal(e.provenance.keyword_search_version,KEYWORD_SEARCH_VERSION);
});
test('zero search hits are checked absence in extracted terms, not missing classifier or labels',()=>{
 const q=query({terms:['UnknownLibrary']}),e=summarizeQuery([{key:'a',skills:['Python'],semantic_labeled:true}],q,publication);
 assert.equal(e.keyword_result.items.length,0);assert.equal(queryOutcome(q,e).status,'completed');assert.match(evidenceBlocks([e])[0].text,/未命中/);assert.doesNotMatch(evidenceBlocks([e])[0].text,/排名靠前的是Python/);
 const empty=summarizeQuery([{key:'a',skills:[],semantic_labeled:false}],q,publication);assert.equal(queryOutcome(q,empty).status,'pending');
 assert.equal(queryOutcome(q,{...e,keyword_result:undefined}).status,'pending');
});
test('graph keeps a verified zero-hit query read-only instead of proposing preparation',async()=>{
 const root='E:/Codex/work/2026-12-11-keyword-search-tests';await fs.mkdir(root,{recursive:true});
 const repository=createAssistantSessionStore(await fs.mkdtemp(root+'/case-'),{protect:async(_op,value)=>value});let prepared=0;
 const q=query({focus:'待核实词',terms:['UnknownLibrary']});
 const agent=createTaskQueryAgent({reviewGoals:async({plan})=>plan,repository,workspace:{},collection:{},preparation:{setDelivery(){},propose:async()=>{prepared++;throw Error('unexpected preparation');}},store:{roleOptions:async()=>[],readiness:async()=>({status:'ready',publication}),query:async p=>[summarizeQuery([{key:'a',skills:['Python'],semantic_labeled:true}],p.queries[0],publication)]},selectRoles:async()=>[{target:publication.role,status:'matched',role:publication.role,role_id:consultationRoleId(publication.role)}],getModel:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'}),fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify({blocks:[{type:'text',text:'已提取词表中没有命中，不能据此断定原始JD没有要求。',refs:['q1']}]})},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1}})});
 const result=await agent.run({message:'核实指定技术'},{route:'career',plan:plan(q)});assert.equal(prepared,0);assert.equal(result.requirement_check.status,'completed');assert(!result.blocks.some(b=>b.type==='chart'));
});
