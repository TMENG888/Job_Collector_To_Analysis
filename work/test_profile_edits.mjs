import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createResumeMatching} from './resume_matching.mjs';
import {validateProfilePlan,applyProfileChanges,profileReviewPrompt} from './profile_edit_contract.mjs';
import {createProfileVersions} from './profile_versions.mjs';
import {profileMatchingText} from './resume_matching_memory.mjs';
import {compileSkills,profileSkillEvidence} from './resume_keyword_matching.mjs';
const base='E:/Codex/temp/20261125-profile-edit';await fs.mkdir(base,{recursive:true});
const initial={summary:'Python采集',skills:[{name:'Python',evidence:'我会Python'}],projects:[],business_experience:[],query_facets:['Python','采集','开发','Python采集'],matching_query:'Python',unknowns:[]};
const message='先检查画像里有没有FastAPI，没有就补充进去，我会FastAPI。';
const requests=[{target:'FastAPI',instruction:'没有则新增FastAPI',evidence:'我会FastAPI'}];
const change={request:0,field:'skills',op:'add',index:1,before:null,after:{name:'FastAPI',evidence:'我会FastAPI'},evidence:'我会FastAPI'};
async function fixture(){
 const directory=await fs.mkdtemp(base+'/case-'),id=randomUUID(),dir=directory+'/runs/'+id;await fs.mkdir(dir,{recursive:true});
 const put=(p,v)=>fs.writeFile(p,JSON.stringify(v));
 await put(dir+'/state.json',{id,sessionId:id,revision:1,role:'爬虫/数据采集',status:'completed'});await put(dir+'/profile.json',initial);await put(dir+'/result.json',{profile:initial,jobs:[]});await put(directory+'/index.json',[id]);
 let calls=0,broken=false;
 const model={status:async()=>({configured:true,usage:{requests:calls,input:10,output:20,estimate:.0002,unknown:0}}),request:async(prompt)=>{calls++;return prompt===profileReviewPrompt?{checks:[{request:0,passed:true}],consistent:true,preserved:true,issues:[]}:broken?{changes:[]}:{changes:[change],reply:'补充FastAPI'};}};
 const options={directory,dataDir:directory,modelFactory:()=>model,store:{load:async()=>{throw Error('测试不应执行检索')}},catalog:async()=>({roles:[]})};
 const service=createResumeMatching(options),body={id,message,requests,if_missing_skill:'FastAPI',shareConfirmed:true,requestId:randomUUID()};
 return {directory,id,service,body,options,model,put,calls:()=>calls,break:v=>broken=v};
}
test('profile operation contract separates read, edit, rematch and results, checks evidence and ordering',()=>{
 assert.equal(validateProfilePlan({type:'profile',steps:[{operation:'read_profile'},{operation:'update_profile',requests,if_missing_skill:'FastAPI'}]},message).steps.length,2);
 for(const operation of ['read_profile','rematch','read_results'])assert.equal(validateProfilePlan({type:'profile',steps:[{operation}]},message).steps[0].operation,operation);
 assert.throws(()=>validateProfilePlan({type:'profile',steps:[{operation:'rematch'},{operation:'update_profile',requests}]},message),/order/);
 assert.throws(()=>validateProfilePlan({type:'profile',steps:[{operation:'update_profile',requests:[{...requests[0],evidence:'我会Docker'}]}]},message),/evidence/);
});
test('backend applies exact patch, rejects stale before, duplicate skills and missing requests',()=>{
 const r=applyProfileChanges(initial,{changes:[change]},{message,requests});assert.deepEqual(r.profile.skills.map(s=>s.name),['Python','FastAPI']);assert.match(profileMatchingText(r.profile),/FastAPI/);
 assert.deepEqual(initial.skills.map(s=>s.name),['Python']);
 assert.throws(()=>applyProfileChanges(initial,{changes:[change]},{message,requests:[...requests,requests[0]]}),/遗漏/);
 assert.throws(()=>applyProfileChanges(initial,{changes:[{...change,op:'replace',index:0,before:{name:'wrong'}}]},{message,requests}),/不一致/);
 assert.throws(()=>applyProfileChanges(initial,{changes:[change,change]},{message,requests}),/重复/);
});
test('conditional absent branch saves once; present branch and replay avoid model calls; reopened profile persists',async()=>{
 const f=await fixture(),before=await f.service.currentProfile(f.id),edited=await f.service.editProfile(f.body);
 assert.equal(edited.status,'completed');assert.equal(edited.revision,2);assert.equal(f.calls(),2);assert.notEqual(edited.version,before.version);
 assert.deepEqual(await f.service.editProfile(f.body),edited);assert.equal(f.calls(),2);
 const duplicate=await f.service.editProfile({...f.body,requestId:randomUUID()});assert.equal(duplicate.status,'unchanged');assert.equal(f.calls(),2);
 const current=await createResumeMatching(f.options).currentProfile(f.id);assert.equal(current.version,edited.version);assert.equal(current.profile.skills.filter(s=>s.name==='FastAPI').length,1);
 assert.equal((await f.service.result(f.id)).profile_stale,true);
 assert.equal((await f.service.conversation(f.id)).profileVersion,edited.version);
 const dirs=await fs.readdir(f.directory+'/profile-versions/'+f.id);const version=JSON.parse(await fs.readFile(f.directory+'/profile-versions/'+f.id+'/'+edited.version+'.json'));assert.equal(version.parentVersion,before.version);assert.deepEqual(version.changes,[change]);assert.ok(dirs.includes('head.json'));
});
test('invalid draft retains current pointer, recovery uses same valid profile, failed latest legacy run is readable',async()=>{
 const f=await fixture(),before=await f.service.currentProfile(f.id);f.break(true);const failed=await f.service.editProfile(f.body);assert.equal(failed.status,'failed');assert.equal((await f.service.currentProfile(f.id)).version,before.version);
 f.break(false);assert.equal((await f.service.editProfile({...f.body,requestId:randomUUID()})).status,'completed');
 const g=await fixture(),bad=randomUUID();await fs.mkdir(g.directory+'/runs/'+bad);await g.put(g.directory+'/runs/'+bad+'/state.json',{id:bad,sessionId:g.id,status:'failed',parentId:g.id});await g.put(g.directory+'/index.json',[bad,g.id]);assert.deepEqual((await g.service.currentProfile(bad)).profile,initial);
});
test('optimistic version check refuses a stale concurrent draft',async()=>{
 const f=await fixture(),v=createProfileVersions({directory:f.directory,readRun:async id=>JSON.parse(await fs.readFile(f.directory+'/runs/'+id+'/state.json')),readProfile:async id=>JSON.parse(await fs.readFile(f.directory+'/runs/'+id+'/profile.json'))});
 const old=await v.current(f.id);await f.service.editProfile(f.body);
 await assert.rejects(v.commit(f.id,{baseVersion:old.version,profile:initial,changes:[]}),/新版本/);
 assert.equal((await v.current(f.id)).profile.skills.length,2);
});
test('minor schema placement and whitespace normalize without inventing evidence',()=>{
 const message='我的 fatsapi 框架没写，帮我补进去';
 const p=validateProfilePlan({type:'profile',steps:[{operation:'read_profile'},{operation:'update_profile',requests:[{target:'fatsapi框架',instruction:'补充',evidence:'我的 fatsapi 框架没写',skill_name:'FastAPI',if_missing_skill:'FastAPI'}]}]},message);
 assert.equal(p.steps[1].requests[0].target,'fatsapi 框架');assert.equal(p.steps[1].if_missing_skill,'FastAPI');
 assert.equal(p.steps[1].requests[0].if_missing_skill,undefined);
 const c={...change};delete c.evidence;
 const result=applyProfileChanges(initial,{changes:[c]},{message:'我会FastAPI',requests});assert.equal(result.changes[0].evidence,'我会FastAPI');
});
test('normalized spelling participates in matching only with retained literal source',()=>{
 const compiled=compileSkills({entries:[{canonical:'FastAPI',aliases:[]}]});
 assert.equal(profileSkillEvidence({skills:[{name:'FastAPI',source_name:'fatsapi',evidence:'我的 fatsapi 框架'}]},compiled).has('FastAPI'),true);
 assert.equal(profileSkillEvidence({skills:[{name:'FastAPI',source_name:'fatsapi',evidence:'Python'}]},compiled).has('FastAPI'),false);
});
test('semantic rejection allows one draft repair, then preserves valid version if still rejected',async()=>{
 for(const recover of [true,false]){
  const f=await fixture(),before=await f.service.currentProfile(f.id);let draftCalls=0,reviews=0;
  f.model.request=async prompt=>{if(prompt!==profileReviewPrompt){draftCalls++;return {changes:[structuredClone(change)]};}reviews++;return {checks:[{request:0,passed:recover&&reviews===2}],consistent:recover&&reviews===2,preserved:true,issues:['模拟未完成纠正']};};
  const r=await f.service.editProfile(f.body);assert.equal(draftCalls,2);assert.equal(reviews,2);assert.equal(r.status,recover?'completed':'failed');assert.equal((await f.service.currentProfile(f.id)).version===before.version,!recover);
 }
});
