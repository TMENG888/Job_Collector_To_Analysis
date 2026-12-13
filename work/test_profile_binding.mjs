import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {bindConsultationProfile,currentProfileBinding} from './profile_binding.mjs';
import {contextState,routingContext} from './assistant_context.mjs';
import {clearProfileReferences} from './profile_deletion.mjs';
import {createProfilePanel} from './profile_panel.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {profileCareerRequest} from './profile_request.mjs';
import {recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
const profile={profile_id:'saved-a',version:'v1',current_version:'v1',name:'开发实习画像',target_role:'后端开发',profile:{skills:[{name:'SQL',evidence:'使用SQL'}]},sources:[]};
const catalog=[profile,{...profile,profile_id:'saved-b',name:'另一份画像'}];
function state(){return {workspace:{profilePending:{selection:{action:'auto',profile_id:null},candidateIds:['saved-a','saved-b'],roles:['后端开发'],filters:{city:['上海']},excludeFilters:{},requests:[],rematch:true,body:{message:'帮我找上海的后端实习机会'}}},contextMemory:contextState({})};}
const semantic={profile_library:{selection:{action:'auto'},target_roles:[],filters:{}}};
const dependencies={matching:{prepareProfile:async()=>{},profileCatalog:async()=>catalog},store:{}};
test('manual selection survives reopening, synchronizes pending/domain, and invalidates an older intent snapshot',async()=>{
 const dir='E:/Codex/temp/20261211-profile-binding/'+randomUUID(),protect=async(_op,v)=>v;
 const repository=createAssistantSessionStore(dir,{protect}),id=randomUUID(),other=randomUUID();
 for(const sessionId of [id,other])await repository.write({id:sessionId,created:100,updated:100,state:state(),turns:[]});
 const panel=createProfilePanel({repository,matching:{profileCatalog:async()=>catalog,profileLibrary:{get:async()=>profile}},now:()=>100});
 await panel.select({conversationId:id,profileId:profile.profile_id});
 const reopened=await createAssistantSessionStore(dir,{protect}).read(id),w=reopened.state.workspace;
 assert.equal(reopened.updated,101);assert.equal(w.profileBinding.source,'manual');assert.equal(w.profilePending.selection.profile_id,profile.profile_id);
 assert.equal(reopened.state.contextMemory.domains.matching.profileId,profile.profile_id);
 assert.equal(w.profilePending.body.message,'帮我找上海的后端实习机会');assert.deepEqual(w.profilePending.filters,{city:['上海']});
 assert.equal((await repository.read(other)).state.workspace.profileId,undefined);
});
test('routing overrides stale history and legacy saved selections need no manual reselection',async()=>{
 const s=state();s.workspace.profileId=profile.profile_id;s.workspace.profileVersion=profile.version;
 s.contextMemory.domains.matching.profileId='stale';
 assert.equal(routingContext(s).domains.matching.profileId,profile.profile_id);
 assert.equal(currentProfileBinding(s,catalog).source,'saved_selection');
 const request=await profileCareerRequest({message:'完成选择了'},structuredClone(semantic),s,dependencies);
 assert(request.resumePending);assert.equal(request.selection.profile_id,profile.profile_id);
 assert.equal(request.body.message,s.workspace.profilePending.body.message);assert.deepEqual(request.filters,{city:['上海']});
});
test('switching clears prior matching conditions; read and explicit other references never inherit a pending selection',async()=>{
 const s=state();s.workspace.profileId='saved-b';s.workspace.matchingFilters={city:['广州']};
 bindConsultationProfile(s,profile,{source:'manual'});assert.equal(s.workspace.matchingFilters,undefined);
 for(const selection of [{action:'read'},{action:'auto',reference:'尚未上传的简历'}]){
  const r=await profileCareerRequest({message:'查看资料'},{profile_library:{selection,target_roles:[],filters:{}}},s,dependencies);
  assert(!r.resumePending);assert.equal(r.selection.profile_id,undefined);
 }
 const invalid={workspace:{profileId:'deleted',profileBinding:{profile_id:'saved-a',source:'manual'}}};assert.equal(currentProfileBinding(invalid,catalog),null);
 invalid.workspace.profileId='saved-b';assert.equal(currentProfileBinding(invalid,catalog).source,'saved_selection');assert.equal(routingContext(invalid).domains.matching.profileBinding,null);
});
test('deleting a selected profile removes authoritative and remembered binding',()=>{
 const s=state();bindConsultationProfile(s,profile);clearProfileReferences(s,profile.profile_id);
 assert.equal(s.workspace.profileBinding,undefined);assert.equal(s.workspace.profilePending,undefined);
 assert.equal(s.contextMemory.domains.matching.profileId,null);assert.equal(currentProfileBinding(s,catalog),null);
});
test('intent input contains authoritative binding and resolved pending identity without needing new keywords',async()=>{
 const s=state();s.profile_catalog=catalog;bindConsultationProfile(s,profile,{source:'manual'});let seen;
 const output={type:'profile_library',action:'select',profile_id:profile.profile_id,rematch:true,target_roles:['后端开发']};
 const result=await recognizeAssistantIntent({message:'继续吧',state:s,env:{JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'},fetcher:async(_url,o)=>{seen=JSON.parse(JSON.parse(o.body).messages[1].content);return Response.json({choices:[{message:{content:JSON.stringify(output)},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1}});}});
 assert.equal(result.route,'career');assert.equal(seen.profile_selection.source,'manual');assert.equal(seen.profile_pending.selected_profile_id,profile.profile_id);assert.equal(seen.domains.matching.profileId,profile.profile_id);
});
test('manually selected profile continues pending recommendation through profile verification to retrieval',async()=>{
 let verified=0,retrieved=0,queries=0;
 const preparation=createProfilePreparation({directory:'E:/Codex/temp/20261211-profile-binding/'+randomUUID(),legacy:{list:async()=>[]},modelFactory:()=>({request:async(_prompt,data)=>{verified++;assert.equal(data.current_binding.profile_id,saved.profile_id);assert.equal(data.message,'已选择');return {kind:'unspecified',reference:'',profile_ids:[]};},status:async()=>({usage:{}})})});
 const saved=await preparation.library.create({name:'实习画像',role:'后端开发',profile:profile.profile});
 const s=state();s.workspace.profilePending.candidateIds=[saved.profile_id];bindConsultationProfile(s,saved,{source:'manual'});
 const record={id:randomUUID(),state:s,turns:[],updated:1};
 const agent=createMixedCareerAgent({repository:{read:async()=>record,write:async()=>{},withLock:(_id,fn)=>fn(),metadata:()=>({id:record.id})},matching:{prepareProfile:preparation.prepare,profileCatalog:preparation.catalog,retrieveCandidates:async({profile:p})=>{retrieved++;assert.equal(p.skills[0].name,'SQL');return {ranked:[],performance:{}};}},store:{matchingCandidates:async()=>{queries++;return {status:'ready',jobs:[],publication:{id:'fixture',version:'v1'}};}},modelFactory:()=>({request:async()=>({opening:'暂无样本',advice:''}),status:async()=>({usage:{}})})});
 const result=await agent.run({conversationId:record.id,message:'已选择'},structuredClone(semantic));
 assert.equal(verified,1);assert.equal(queries,1);assert.equal(retrieved,1);assert.equal(result.result.profile_id,saved.profile_id);assert.equal(result.result.profile_preparation.status,'ready');
});
