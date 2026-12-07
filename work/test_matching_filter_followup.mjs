import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {matchingFilteredJobs,normalizeMatchingFilters,diagnoseMatchingResults} from './matching_diagnosis.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {validateQueryPlan} from './insight-query-plan.mjs';
import {queryFilterSql} from './insight-query-store.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
const excluded={experience:['3-5年','5-10年','10年以上']},employment={employment_type:['实习','应届']};
const jobs=[['a','广州','未明确',['实习']],['b','深圳','经验不限',['全职','应届']],['c','北京','1年以内',['应届']],['d','上海','3-5年',['实习']],['e','广州','5-10年',['应届']],['f','深圳','未明确',['全职']]].map(([key,city,experience_group,employment_tags])=>({key,city,experience_group,employment_tags,company:key,job_name:'智能体 '+key}));
test('matching inclusion, exclusion and clear are independent; unknown is not unlimited or graduate',()=>{
 const prior=normalizeMatchingFilters({}, {...employment,city:['广州','深圳']});
 assert.deepEqual(matchingFilteredJobs(jobs,prior).map(j=>j.key),['a','b','e']);
 const filters=normalizeMatchingFilters(prior,{city:[],province:[]});
 assert.deepEqual(filters,employment);assert.deepEqual(matchingFilteredJobs(jobs,filters,excluded).map(j=>j.key),['a','b','c']);
 assert.deepEqual(normalizeMatchingFilters(excluded,{experience:[]}),{});
 assert.deepEqual(prior.city,['广州','深圳']);
});
test('intent validates explicit exclusions and preserves clear arrays',()=>{
 const s=validateRecognizedIntent({type:'matching',operation:'matching_read',workspace_filters:{city:[],province:[]},workspace_exclude_filters:excluded},{message:'地点放开吧，不过明确要求三年以上经验的先别给我。'});
 assert.deepEqual(s.workspace_filters,{city:[],province:[]});assert.deepEqual(s.workspace_exclude_filters,excluded);
 assert.throws(()=>validateRecognizedIntent({type:'matching',operation:'matching_read',workspace_exclude_filters:{sql:['drop']}},{message:'排除'}));
});
test('market followups keep exclusion while clearing only geography, and support clearing exclusion',()=>{
 const plan=(filters,extra={})=>({version:2,role:'智能体',followup:true,queries:[{id:'q1',role:'智能体',question:'工资多少',metric:'salary',group:'none',filters,...extra}],background:[]});
 const previous=validateQueryPlan(plan({...employment,city:['深圳']},{exclude_filters:excluded}));
 const next=validateQueryPlan(plan({city:[],province:[]}),{previous});
 assert.deepEqual(next.queries[0].filters,employment);assert.deepEqual(next.queries[0].exclude_filters,excluded);
 const clear=validateQueryPlan(plan({}, {exclude_filters:{experience:[]}}),{previous:next});assert.equal(clear.queries[0].exclude_filters,undefined);assert.deepEqual(clear.queries[0].filters,employment);
});
test('SQL employment OR and experience NOT IN agree with JS, retaining null/unknown experience',()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE facts(data TEXT)');
 for(const j of [...jobs,{key:'null',city:'北京',employment_tags:['实习']}])db.prepare('INSERT INTO facts VALUES(?)').run(JSON.stringify(j));
 try{const sql='SELECT f.data FROM facts f WHERE 1=1'+queryFilterSql('employment_type',employment.employment_type)+queryFilterSql('experience',excluded.experience,{exclude:true});
  assert.deepEqual(db.prepare(sql).all(...employment.employment_type,...excluded.experience).map(r=>JSON.parse(r.data).key),['a','b','c','null']);
  const neither='SELECT f.data FROM facts f WHERE 1=1'+queryFilterSql('employment_type',['应届'],{exclude:true});assert.deepEqual(db.prepare(neither).all('应届').map(r=>JSON.parse(r.data).key),['a','d','f','null']);
 }finally{db.close();}
});
test('new profile result reader applies each patch without deleting saved candidates or changing profile',async()=>{
 const selected=jobs.map(job=>({job,key:job.key,student:{status:'unknown'},ownership:{status:'unknown'},matches:[],gaps:[]}));
 const group={target:{id:'t1',role:'智能体',filters:{},count:3},selected,profile_version:'v1',result_id:'r1'};
 const record={id:randomUUID(),state:{workspace:{profileId:'p1',profileVersion:'v1',matchingRoles:['智能体'],profileResults:{p1:[group]}}},turns:[]};
 const matching={profileCatalog:async()=>[{profile_id:'p1',target_role:'智能体'}],prepareProfile:async()=>({status:'ready',current:{profile_id:'p1',version:'v1',current_version:'v1',profile:{skills:[],projects:[],business_experience:[]}},steps:[],usage:{}})};
 const agent=createMixedCareerAgent({repository:{read:async()=>record,write:async()=>{},withLock:(_id,fn)=>fn(),metadata:()=>({})},matching,store:{},modelFactory:()=>({request:async()=>{throw Error('no new matching or synthesis');},status:async()=>({usage:{}})})});
 const read=patch=>agent.run({conversationId:record.id,message:'调整已有结果'},{workspace_operation:'matching_read',...patch});
 const second=await read({workspace_filters:{...employment,city:['广州','深圳']}});assert.deepEqual(second.result.sources.map(j=>j.key),['a','b','e']);
 const third=await read({workspace_filters:{city:[],province:[]},workspace_exclude_filters:excluded});assert.deepEqual(third.result.sources.map(j=>j.key),['a','b','c']);assert.deepEqual(third.result.filters,employment);assert.deepEqual(third.result.exclude_filters,excluded);
 assert.equal(record.state.workspace.profileId,'p1');assert.equal(record.state.workspace.profileVersion,'v1');assert.equal(record.state.workspace.profileResults.p1[0].selected.length,6);assert.match(third.answer,/全国/);
 const empty=await read({workspace_filters:{city:['汕头']}});assert.equal(empty.result.sources.length,0);assert.match(empty.answer,/此前保存的推荐结果/);assert.match(empty.answer,/重新找岗位/);
 const restored=await read({workspace_filters:{city:[]}});assert.deepEqual(restored.result.sources.map(j=>j.key),['a','b','c']);assert.equal(record.state.workspace.profileResults.p1[0].selected.length,6);
});
test('diagnosis honors saved exclusions instead of quietly relaxing them',()=>{
 const d=diagnoseMatchingResults({result:{jobs,coverage:{},sourceRows:6},filters:employment,excludeFilters:excluded});assert.equal(d.filtering.after,3);assert.deepEqual(d.filtering.excluded,excluded);
});
