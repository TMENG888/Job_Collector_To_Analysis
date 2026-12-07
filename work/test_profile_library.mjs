import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createProfileLibrary,profileHash} from './profile_library.mjs';
import {createProfilePreparation,profileEvidenceFeedback} from './profile_preparation.mjs';
import {validateRecognizedIntent} from './job_assistant_intent_api.mjs';
import {createMixedCareerAgent,requestCareerVerification} from './mixed-career-agent.mjs';
import {profileCareerRequest} from './profile_request.mjs';
import {applyProfileChanges} from './profile_edit_contract.mjs';
import {compileSkills,profileSkillEvidence} from './resume_keyword_matching.mjs';
import {profileStepsToLibrary} from './profile_library_contract.mjs';
const dir=()=>`E:/Codex/temp/20261126-profile-system/${randomUUID()}`;
const profile=text=>({target_role:'智能体',summary:text,skills:[{name:text,evidence:text}],projects:[],business_experience:[],query_facets:[text,text,text,text],matching_query:text});
test('independent identities even same role; CAS, replace and historical use preserve other profiles and immutable versions',async()=>{
 const library=createProfileLibrary({directory:dir()}),a=await library.create({name:'智能体实习版',role:'智能体',profile:profile('Python'),message:'原文'}),b=await library.create({name:'智能体正式版',role:'智能体',profile:profile('Java'),message:'原文'});
 assert.notEqual(a.profile_id,b.profile_id);const bBefore=await library.get(b.profile_id),v2=await library.commit({id:a.profile_id,baseVersion:a.version,profile:profile('SQL'),message:'替换'});
 assert.deepEqual((await library.get(a.profile_id,'previous')).profile,a.profile);
 assert.equal((await library.get(a.profile_id)).version,v2.version);assert.deepEqual(await library.get(b.profile_id),bBefore);
 await assert.rejects(library.commit({id:a.profile_id,baseVersion:a.version,profile:profile('wrong')}),/已有新版本/);
 assert.equal((await library.get(a.profile_id)).version,v2.version);assert.equal((await library.list()).length,2);
 assert.equal((await createProfileLibrary({directory:dir()}).list()).length,0);
});
test('preparation creates from new material without needing a matching run; malformed update keeps version and prevents match',async()=>{
 let bad=false,calls=0;const service=createProfilePreparation({directory:dir(),legacy:{list:async()=>[]},modelFactory:()=>({request:async(_p,input)=>{calls++;return bad?{}:profile(input.resume||'Python');},status:async()=>({usage:{input:2,output:1,estimate:.01,requests:1}})})});
 const state={},body={message:'建立画像',resume:'Python'};
 const first=await service.prepare({state,body,role:'智能体'});assert.equal(first.status,'ready');assert(first.current.profile_id);assert.equal(state.workspace.profileId,first.current.profile_id);
 bad=true;const failed=await service.prepare({state,body:{message:'补充',resume:'SQL'},selection:{action:'merge'}});
 assert.equal(failed.status,'failed');assert.equal(state.workspace.profileVersion,first.current.version);assert.equal((await service.library.get(first.current.profile_id)).hash,first.current.hash);assert.equal(calls,3);
});
test('catalog ambiguity asks once; explicit selection has no parsing calls; unknown identity cannot write',async()=>{
 const service=createProfilePreparation({directory:dir(),legacy:{list:async()=>[]},modelFactory:()=>{throw Error('must not call');}});
 const a=await service.library.create({name:'智能体实习版',role:'智能体',profile:profile('Python')}),b=await service.library.create({name:'智能体正式版',role:'智能体',profile:profile('Java')});
 const state={};const ambiguous=await service.prepare({state,body:{message:'用智能体那份'},selection:{action:'select',reference:'智能体'}});assert.equal(ambiguous.candidates.length,2);assert.equal(state.workspace.profileId,undefined);
 const unsafe=await service.prepare({state,body:{message:'用智能体那份'},selection:{action:'select',reference:'智能体那份',profile_id:a.profile_id}});assert.equal(unsafe.status,'clarification');assert.equal(unsafe.candidates.length,2);
 const selected=await service.prepare({state,body:{message:'实习版'},selection:{action:'select',profile_id:a.profile_id}});assert.equal(selected.current.profile_id,a.profile_id);
 await assert.rejects(service.prepare({state,body:{message:'改'},selection:{profile_id:randomUUID(),action:'update'}}),/不属于/);
 assert.equal((await service.library.get(b.profile_id)).hash,profileHash(profile('Java')));
});
test('invalid evidence repair points to the exact field, without silently accepting spliced citations',()=>{
 const feedback=profileEvidenceFeedback({skills:[{name:'SQL',evidence:'SQL'}],projects:[{name:'项目',evidence:'文件一内容文件二内容'}]},'SQL 文件一内容\n【另一份文件】\n文件二内容','invalid evidence');
 assert.equal(feedback.invalid_evidence.length,1);assert.equal(feedback.invalid_evidence[0].field,'projects');assert.equal(feedback.invalid_evidence[0].index,0);
 assert.throws(()=>validateRecognizedIntent({type:'profile',steps:[{operation:'update_profile',requests:[{target:'采集服务',instruction:'补充部署维护',evidence:'采集服务是我部署的'}],if_missing_skill:'采集服务部署与维护'}]},{message:'采集服务是我部署的'}),/invalid_profile_condition/);
});
test('one bounded verification schema repair, no retry on transport failure',async()=>{
 let calls=0;const model={request:async(_p,input)=>{calls++;if(calls===1)throw Error('DeepSeek返回非JSON');assert(input.validation_feedback);return {selected:[],limitation:'暂无'};}};
 assert.deepEqual(await requestCareerVerification(model,{}),{selected:[],limitation:'暂无'});assert.equal(calls,2);
 calls=0;await assert.rejects(requestCareerVerification({request:async()=>{calls++;throw Error('DeepSeek请求失败');}},{}),/请求失败/);assert.equal(calls,1);
});
test('ambiguity followup retains the original per-target cities and desired match',async()=>{
 const id=randomUUID(),plan={targets:[{id:'t1',role:'智能体',filters:{city:['深圳']},count:3,market_metrics:[]}],preferences:{}};
 const state={workspace:{profilePending:{selection:{action:'select',reference:'智能体那份'},candidateIds:[id],roles:['智能体'],filters:{},requests:[],rematch:true,body:{message:'用智能体那份找深圳的'},plan}}};
 const request=await profileCareerRequest({message:'用实习版'},{profile_library:{selection:{action:'select',profile_id:id,reference:'实习版'},target_roles:[],filters:{}}},state,{matching:{prepareProfile:()=>{},profileCatalog:async()=>[]},store:{}});
 assert.deepEqual(request.plan.targets[0].filters.city,['深圳']);assert.equal(request.selection.profile_id,id);assert.equal(request.prepareOnly,false);
 const candidate={type:'career_plan',targets:[{...plan.targets[0],market_when:'if_needed'}],preferences:{student:'',avoid_full_ownership:'',salary:''},profile_selection:{action:'select',profile_id:id}};
 const validated=validateRecognizedIntent(candidate,{message:'用实习版',state});assert.deepEqual(validated.career_plan.targets[0].filters.city,['深圳']);
 assert.throws(()=>validateRecognizedIntent({...candidate,targets:[{...candidate.targets[0],filters:{city:['广州']}}]},{message:'用实习版',state}),/region_not/);
});
test('historical selection cannot fall back to an ordinary rematch of current profile',()=>{
 assert.throws(()=>validateRecognizedIntent({type:'profile',steps:[{operation:'rematch'}]},{message:'用上次修改前的智能体画像再看看'}),/historical_selection/);
 const result=validateRecognizedIntent({type:'profile_library',action:'select',version:'previous',rematch:true},{message:'用上次修改前的智能体画像再看看'});assert.equal(result.profile_library.selection.version,'previous');
});
test('current project title plus source evidence can supply a skill absent from the skills array',()=>{
 const p={skills:[],projects:[{name:'SQL订单统计项目',responsibility:'写查询和检查结果',evidence:'课程里用SQL做过订单统计，我负责写查询和检查结果。'}]};
 const compiled=compileSkills({entries:[{canonical:'SQL',aliases:[]}]});assert(profileSkillEvidence(p,compiled).has('SQL'));
});
test('new intent types and career profile selector accept identity/version and reject invented keys',()=>{
 const v=validateRecognizedIntent({type:'profile_library',action:'list'},{message:'我存了哪些画像'});assert.equal(v.profile_library.selection.action,'list');
 assert.throws(()=>validateRecognizedIntent({type:'profile_library',action:'replace',sql:'DROP'},{message:'替换'}),/invalid_profile/);
});
test('explicit independent creation, replacement and save-only requests cannot be routed to merge or matching',()=>{
 const state={has_profile_material:true};
 assert.throws(()=>validateRecognizedIntent({type:'profile_library',action:'update'},{state,message:'这是另一份简历，其他那份留着'}),/requires_create/);
 assert.throws(()=>validateRecognizedIntent({type:'profile_library',action:'create'},{state,message:'替换爬虫版，别合并'}),/requires_replace/);
 assert.throws(()=>validateRecognizedIntent({type:'profile_library',action:'create',rematch:true},{state,message:'只保存，不用匹配'}),/readonly_no_matching/);
 const result=validateRecognizedIntent({type:'profile_library',action:'create'},{state,message:'单独新建，只保存'});
 assert.equal(result.profile_library.selection.action,'create');
});
test('known legacy select/rematch envelopes preserve identity and city but reject conflicting IDs or unknown operations',()=>{
 const id=randomUUID();
 const result=profileStepsToLibrary({type:'profile',steps:[{operation:'select',profile_id:id},{operation:'rematch',target_roles:['智能体'],filters:{city:['深圳']}}]});
 assert.equal(result.profile_id,id);assert.equal(result.rematch,true);assert.deepEqual(result.filters.city,['深圳']);
 assert.throws(()=>profileStepsToLibrary({type:'profile',steps:[{operation:'select',profile_id:id},{operation:'update_profile',profile_id:randomUUID(),requests:[]}]}),/conflicting_id/);
 assert.throws(()=>profileStepsToLibrary({type:'profile',steps:[{operation:'select',profile_id:id},{operation:'delete_all'}]}),/invalid_profile_step/);
});
test('real graph prepares profile first, pins result version, stops all job reads when preparation fails',async()=>{
 const rec={id:randomUUID(),state:{},turns:[]};let queried=0;
 const modelFactory=()=>({request:async()=>{throw Error('no synthesis on failed prepare');},status:async()=>({usage:{input:0,output:0,estimate:0}})});
 const matching={prepareProfile:async({state})=>{state.workspace??={};return {status:'failed',steps:[],usage:{},message:'新材料未生效'};},profileCatalog:async()=>[]};
 const agent=createMixedCareerAgent({repository:{withLock:(_id,fn)=>fn(),read:async()=>rec,write:async()=>{},metadata:()=>({})},matching,store:{matchingCandidates:async()=>{queried++;throw Error('must not query');}},modelFactory});
 const plan={type:'career_plan',targets:[{id:'t1',role:'智能体',filters:{},count:1,market_metrics:[]}],preferences:{},tasks:[]};
 const out=await agent.run({conversationId:rec.id,message:'上传并推荐',resume:'Python'},{career_plan:plan});
 assert.equal(out.result.status,'failed');assert.equal(queried,0);assert.equal(out.trace[0].tool,'prepare_profile');assert.match(out.answer,/未生效/);
});
test('pure profile operations must wait for preparation before answering, never invoke recommendation synthesis',async()=>{
 const rec={id:randomUUID(),state:{},turns:[]};let finished=false;
 const agent=createMixedCareerAgent({repository:{withLock:(_id,fn)=>fn(),read:async()=>rec,write:async()=>{},metadata:()=>({})},matching:{profileCatalog:async()=>[],prepareProfile:async({state})=>{await new Promise(r=>setTimeout(r,30));finished=true;state.workspace={};return {status:'ready',steps:[],message:'已保存指定画像',usage:{}};}},store:{},modelFactory:()=>({request:async()=>{throw Error('no model needed');},status:async()=>({usage:{}})})});
 const out=await agent.run({conversationId:rec.id,message:'只保存'},{profile_library:{selection:{action:'create'},requests:[],rematch:false,target_roles:[],filters:{}}});
 assert(finished);assert.equal(out.answer,'已保存指定画像');assert.deepEqual(out.trace.find(s=>s.node==='answer').depends_on,['profile']);
});
test('sequential append indices are safe; explicitly unlearned skills do not count as positive skill hits',()=>{
 const p=profile('Python'),message='会SQL和Go，分布式反爬没做过',requests=[{target:'SQL',instruction:'添加SQL',evidence:'SQL'},{target:'Go',instruction:'添加Go',evidence:'Go'}];
 const changes=['SQL','Go'].map((name,i)=>({request:i,field:'skills',op:'add',index:1+i,before:null,after:{name,evidence:name},evidence:name}));
 assert.equal(applyProfileChanges(p,{changes},{message,requests}).profile.skills.length,3);
 const compiled=compileSkills({entries:[{canonical:'分布式反爬',aliases:[]}]});
 assert.equal(profileSkillEvidence({skills:[{name:'分布式反爬',qualification:'未做过',evidence:'分布式反爬没做过'}]},compiled).size,0);
});
