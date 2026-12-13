import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {latestProfileChoices,profileChoiceMessage,isUserProfile} from './profile_choices.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';
const row=(id,role,time,extra={})=>({profile_id:id,name:role+'版',target_role:role,updated_at:time,current_version:'v',versions:[{version:'v',revision:2}],...extra});
test('latest directory is stable, per direction, and never mutates or deletes historical identities',()=>{
 const old=row('old','数据工程','2026-01-01'),latest=row('new','数据工程','2026-02-01'),other=row('other','质量工程','2026-01-05');
 const input=[old,other,latest],snapshot=structuredClone(input);
 assert.deepEqual(latestProfileChoices(input).map(p=>p.profile_id),['new','other']);assert.deepEqual(input,snapshot);
});
test('internal IDs use actual profile labels; marked fixtures are excluded but testing careers remain',()=>{
 const all=[row('internal','role_abcdef','2026-03-01',{profile_role:'视觉设计',name:'role_abcdef版'}),row('test','软件测试','2026-02-01'),row('copy','视觉设计','2026-04-01',{name:'验收专用副本'})];
 const choices=latestProfileChoices(all);assert.equal(choices.length,2);assert.equal(choices[0].target_role,'视觉设计');assert(choices.every(isUserProfile));assert(!profileChoiceMessage(choices).includes('role_'));assert(!profileChoiceMessage(choices).includes('验收专用'));
 const unknown=[row('x','role_aa','2026-01-01'),row('y','role_bb','2026-01-02')];assert.equal(latestProfileChoices(unknown).length,2);
});
test('clarification defaults to latest directions, includes distinguishing metadata, and keeps old explicit selection',async()=>{
 const service=createProfilePreparation({directory:'E:/Codex/work/2026-12-08-profile-choices/'+randomUUID(),legacy:{list:async()=>[]},modelFactory:()=>({request:async(_prompt,data)=>data.reference?{kind:'matched',reference:data.reference,profile_ids:[data.proposed_profile_id]}:{kind:'unspecified',reference:'',profile_ids:[]},status:async()=>({usage:{}})})});
 const profile={target_role:'视觉设计',skills:[]};
 const old=await service.library.create({name:'第一份设计简历',role:'视觉设计',profile,sources:[{kind:'document',name:'早期设计.pdf'}]});
 const latest=await service.library.create({name:'第二份设计简历',role:'视觉设计',profile,sources:[{kind:'document',name:'近期设计.pdf'}]});
 await service.library.create({name:'运营版',role:'内容运营',profile:{...profile,target_role:'内容运营'}});
 await service.library.create({name:'线上验收专用副本',role:'测试数据',profile});
 const r=await service.prepare({state:{},body:{message:'请推荐合适的机会'}});
 assert.equal(r.status,'clarification');assert.equal(r.candidates.length,2);assert(r.candidates.some(p=>p.profile_id===latest.profile_id));assert(!r.candidates.some(p=>p.profile_id===old.profile_id));assert.match(r.message,/近期设计.pdf/);assert.match(r.message,/更新时间/);assert(!r.message.includes('专用副本'));
 const followup=await service.prepare({state:{workspace:{profilePending:{candidateIds:r.candidates.map(p=>p.profile_id)}}},selection:{reference:'视觉设计',profile_id:latest.profile_id},body:{message:'就用视觉设计的'}});assert.equal(followup.current.profile_id,latest.profile_id);
 const selected=await service.prepare({state:{},selection:{reference:'早期设计.pdf',profile_id:old.profile_id},body:{message:'使用早期设计.pdf'}});assert.equal(selected.current.profile_id,old.profile_id);
 assert.equal((await service.library.list()).length,4);
});
