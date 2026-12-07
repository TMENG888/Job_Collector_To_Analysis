import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {profilePolicyOptions,profileFactOptions,applyPolicyChoices,policyQuery,jobsUnderPolicy,chooseProfilePolicy} from './profile_matching_policy.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';
import {readPublishedCandidates,openQueryDatabase} from './insight-query-store.mjs';
import {profileCareerRequest} from './profile_request.mjs';
const root='E:/Codex/temp/profile-filter-choices';await fs.mkdir(root,{recursive:true});
const option=(field,label)=>profilePolicyOptions.find(o=>o.field===field&&o.label===label).id;
const evidence=[{id:'E1',text:'本科在读，2027年预计毕业，有实习经历。'}];
function raw(){return {facts:Object.entries({education:'本科',enrollment:'在读',graduation:'预计毕业',experience:'仅记录实习或项目，未证实全职年限'}).map(([field,label])=>({field,option_id:profileFactOptions.find(o=>o.field===field&&o.label===label).id,evidence_ids:['E1']})),fields:[{field:'experience',include_ids:['经验不限','1年以内'].map(v=>option('experience',v)),exclude_ids:[],evidence_ids:['E1']},{field:'employment_type',include_ids:['实习','应届'].map(v=>option('employment_type',v)),exclude_ids:[],evidence_ids:['E1']},{field:'education',include_ids:[],exclude_ids:[],evidence_ids:[]}],combination:'any'};}
const policy=()=>applyPolicyChoices(raw(),{evidence});
const profile={summary:'Python',skills:[{name:'Python',evidence:'Python'}],projects:[],business_experience:[],query_facets:['Python','Python','Python','Python'],matching_query:'Python'};
const dir=()=>root+'/'+randomUUID();
const jobs=[['intern','未明确',['全职','实习'],'广州'],['grad','未明确',['全职','应届'],'深圳'],['junior','1年以内',['全职'],'广州'],['unlimited','经验不限',['全职'],'北京'],['senior','3-5年',['全职'],'广州'],['unknown','未明确',['全职'],'深圳'],['senior-intern','3-5年',['实习'],'上海']].map(([key,experience_group,employment_tags,city])=>({key,experience_group,employment_tags,city,description:'Python',content_hash:key}));
test('fixed IDs reject invented options and wrong evidence; OR is different from AND',()=>{
 const p=policy();assert.deepEqual(jobsUnderPolicy(jobs,policyQuery(p,'agent')).map(j=>j.key),['intern','grad','junior','unlimited','senior-intern']);
 assert.equal(jobsUnderPolicy(jobs,policyQuery({...p,combination:'all'},'agent')).length,0);
 const bad=raw();bad.fields[0].include_ids=['2年以内'];assert.throws(()=>applyPolicyChoices(bad,{evidence}),/选项/);
 const missing=raw();missing.facts[0].evidence_ids=['unknown'];assert.throws(()=>applyPolicyChoices(missing,{evidence}),/证据编号/);
 const conflict=raw();conflict.fields[0].exclude_ids=[conflict.fields[0].include_ids[0]];assert.throws(()=>applyPolicyChoices(conflict,{evidence}),/冲突/);
});
test('field patches retain other facts, membership and OR logic; exclusion wins across groups',()=>{
 const p=policy(),patch={facts:[],fields:[{field:'experience',include_ids:p.fields.experience.include,exclude_ids:['3-5年','5-10年','10年以上'].map(v=>option('experience',v)),evidence_ids:['E1']}]};
 const changed=applyPolicyChoices(patch,{current:p,evidence});assert.deepEqual(changed.facts,p.facts);assert.deepEqual(changed.fields.employment_type,p.fields.employment_type);assert.equal(changed.combination,p.combination);
 assert.deepEqual(jobsUnderPolicy(jobs,policyQuery(changed,'agent')).map(j=>j.key),['intern','grad','junior','unlimited']);
});
test('SQL applies cross-field OR before recall, plus region and exclusion, exactly like JS',async()=>{
 const folder=dir();await fs.mkdir(folder);const database=folder+'/source.sqlite',filename=folder+'/query.sqlite',db=new DatabaseSync(database),q=openQueryDatabase(filename);
 db.exec('CREATE TABLE jobs(job_key TEXT,content_hash TEXT,raw TEXT)');for(const j of jobs){db.prepare('INSERT INTO jobs VALUES(?,?,?)').run(j.key,j.key,JSON.stringify({job_description:'Python'}));q.prepare('INSERT INTO facts VALUES(?,?,?,?)').run(j.key,j.key,'rules',JSON.stringify(j));q.prepare('INSERT INTO members VALUES(?,?,?,?)').run('pub',j.key,j.key,'include');}db.close();q.close();
 const p=policy();p.role_regions={agent:{city:['广州','深圳']}};p.fields.experience.exclude=[option('experience','3-5年')];const query=policyQuery(p,'agent');
 const result=readPublishedCandidates({filename,database,publication:{id:'pub',rules_hash:'rules'},...query});assert.deepEqual(result.jobs.map(j=>j.key).sort(),jobsUnderPolicy(jobs,query).map(j=>j.key).sort());assert.deepEqual(result.jobs.map(j=>j.key),['grad','intern','junior']);
 assert.throws(()=>readPublishedCandidates({filename,database,publication:{id:'pub',rules_hash:'rules'},filter_groups:[{}]}),/不能为空/);
});
test('initial profile saves choices; repeat and switched profile versions never regenerate choices',async()=>{
 let choices=0;const service=createProfilePreparation({directory:dir(),matchingPolicies:true,legacy:{list:async()=>[]},modelFactory:()=>({request:async(_p,input)=>{if(input.task==='profile_filter_choices'){choices++;return raw();}return structuredClone(profile);},status:async()=>({usage:{}})})});
 const state={},first=await service.prepare({state,body:{message:'建立画像',resume:'本科在读，2027年预计毕业，有实习经历。Python'},role:'agent'});assert.equal(first.status,'ready');assert.equal(choices,1);assert(first.current.profile.matching_policy);
 const a=first.current,b=await service.library.create({name:'另一份',profile:{...profile,matching_policy:{...policy(),combination:'all'}}});
 for(const current of [a,b,a]){const result=await service.prepareMatchingPolicy({current,body:{message:'再找几个'},targets:[{role:'agent',filters:{}}],requestId:randomUUID()});assert.equal(result.current.version,current.version);assert.equal(result.targets[0].filter_groups.length,current===b?0:2);}
 assert.equal(choices,1);
 const changed=await service.prepareMatchingPolicy({current:a,body:{message:'深圳的'},targets:[{role:'agent',filters:{city:['深圳']}}],requestId:randomUUID()});assert.notEqual(changed.current.version,a.version);
 const cleared=await service.prepareMatchingPolicy({current:changed.current,body:{message:'地点放开'},targets:[{role:'agent',filters:{city:[],province:[]}}],requestId:randomUUID()});assert.equal(cleared.targets[0].filters.city,undefined);assert.deepEqual(cleared.current.profile.matching_policy.fields,a.profile.matching_policy.fields);assert.equal(choices,1);
 const old=await service.library.get(a.profile_id,a.version);assert.deepEqual(old.profile,a.profile);const historic=await service.prepareMatchingPolicy({current:old,body:{message:'用旧版找找'},targets:[{role:'agent',filters:{}}],requestId:randomUUID()});assert.equal(historic.current.version,a.version);assert.equal(choices,1);
 assert.deepEqual((await service.library.get(b.profile_id)).profile,b.profile);
});
test('invalid update preserves the current version; unmentioned fields cannot be changed',async()=>{
 let calls=0;const service=createProfilePreparation({directory:dir(),matchingPolicies:true,legacy:{list:async()=>[]},modelFactory:()=>({request:async()=>{calls++;return {facts:[],fields:[{field:'education',include_ids:[],exclude_ids:[],evidence_ids:[]}]};},status:async()=>({usage:{requests:calls}})})});
 const a=await service.library.create({profile:{...profile,matching_policy:policy()}});await assert.rejects(service.prepareMatchingPolicy({current:a,body:{message:'排除三年以上经验'},targets:[],requestId:randomUUID()}),/只能修改指定/);assert.equal(calls,2);assert.equal((await service.library.get(a.profile_id)).version,a.version);
});
test('profile selection does not inherit another profile session filters; clear arrays survive',async()=>{
 const r=await profileCareerRequest({message:'切换后地点放开'},{workspace_operation:'matching',workspace_roles:['agent'],workspace_filters:{city:[]}},{workspace:{matchingFilters:{city:['上海'],employment_type:['全职']}}},{matching:{usesSavedMatchingPolicy:true,prepareProfile:()=>{},profileCatalog:async()=>[]},store:{}});
 assert.deepEqual(r.plan.targets[0].filters,{city:[]});
});
test('strict employment followup rejects a permissive OR and repairs only the original default branch',async()=>{
 let calls=0;const current=policy(),model={request:async()=>{calls++;return {facts:[],fields:[{field:'employment_type',include_ids:current.fields.employment_type.include,exclude_ids:[],evidence_ids:['E1']},...(calls===1?[]:[{field:'experience',include_ids:[],exclude_ids:[],evidence_ids:[]}])],combination:'any'};}};
 const p=await chooseProfilePolicy(model,{text:'先看实习或应届',message:'先看实习或应届',current,allowedFields:['employment_type']});assert.equal(calls,2);assert.equal(p.fields.experience.include.length,0);assert.deepEqual(p.facts,current.facts);
 assert.deepEqual(jobsUnderPolicy(jobs,policyQuery(p,'agent')).map(j=>j.key),['intern','grad','senior-intern']);
});
test('qualification changes use the existing confirmation draft and preserve the effective version until commit',async()=>{
 const p=policy(),service=createProfilePreparation({directory:dir(),matchingPolicies:true,legacy:{list:async()=>[]},modelFactory:()=>({request:async(prompt,input)=>{
  if(input.task==='profile_filter_choices')return {facts:[{field:'enrollment',option_id:profileFactOptions.find(o=>o.field==='enrollment'&&o.label==='已毕业').id,evidence_ids:['E1']}],fields:[]};
  if(prompt.includes('核验局部修改'))return {complete:true,consistent:true,preserved:true};return {changes:[]};
 },status:async()=>({usage:{}})})});
 const a=await service.library.create({name:'原画像',profile:{...profile,matching_policy:p}}),state={workspace:{profileId:a.profile_id}};
 const result=await service.prepare({state,selection:{action:'update',profile_id:a.profile_id},body:{message:'我已经毕业了，更新在读状态'},requestId:randomUUID()});
 assert.equal(result.status,'pending_confirmation');assert.equal((await service.library.get(a.profile_id)).version,a.version);assert.equal(result.draft.preview[0].entity,'matching_policy');
 const saved=await service.commitDraft(result.draft);assert.equal(saved.profile.matching_policy.facts.enrollment.label,'已毕业');assert.deepEqual(saved.profile.matching_policy.fields,p.fields);assert.deepEqual((await service.library.get(a.profile_id,a.version)).profile.matching_policy,p);
});
