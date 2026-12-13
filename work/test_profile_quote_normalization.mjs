import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {exactSourceQuote,validateMatchingProfile,validateMatchingReviews} from './resume_matching_contract.mjs';
import {createProfilePreparation,profileEvidenceFeedback} from './profile_preparation.mjs';

const profile=evidence=>({summary:'系统维护实践',skills:[{name:'集群维护',evidence}],projects:[],business_experience:[],query_facets:['系统','维护','部署','监控'],matching_query:'系统维护与部署'});
const directory=()=>`E:/Codex/temp/20261209-profile-quote-fix/${randomUUID()}`;

test('trace regression: comma width and whitespace restore the actual original quote',()=>{
  const source='● 部署 Envoy Gateway 作为集群入口网关, 配置 Gateway、HTTPRoute, 实现域名路由与入口流量管控;';
  const quote='部署 Envoy Gateway 作为集群入口网关，配置 Gateway、HTTPRoute';
  const result=validateMatchingProfile(profile(quote),source);
  assert.equal(result.skills[0].evidence,'部署 Envoy Gateway 作为集群入口网关, 配置 Gateway、HTTPRoute');
  assert(source.includes(result.skills[0].evidence));
  assert.deepEqual(profileEvidenceFeedback(result,source,'check').invalid_evidence,[]);
});

test('character contract: keep exact matches first and preserve original offsets in both directions',()=>{
  for(const [source,quote,expected] of [
    ['甲，乙；另有甲,乙','甲,乙','甲,乙'],
    ['🚀 监控，\n 告警','监控,告警','监控，\n 告警'],
    ['使用 C++、.NET, 处理 v1.2 数据','C++、.NET，处理 v1.2','C++、.NET, 处理 v1.2'],
    ['数据校验,\r\n生成报告','数据校验，生成报告','数据校验,\r\n生成报告'],
  ])assert.equal(exactSourceQuote(source,quote),expected);
});

test('character contract: reject rewrites, missing punctuation, noncontiguous evidence and changed facts',()=>{
  for(const [source,quote] of [
    ['负责部署,不负责模型训练','负责部署，负责模型训练'],
    ['部署服务,由同事维护数据库,收集日志','部署服务，收集日志'],
    ['文件甲：负责部署\n【另一份文件】\n文件乙：监控告警','负责部署监控告警'],
    ['熟悉 C++、.NET,实习 2 年','熟悉 C、NET，实习 2 年'],
    ['使用 v1.2,延迟 0.5 秒','使用 v12，延迟 05 秒'],
    ['编写脚本,执行测试','编写脚本执行测试'],
    ['编写脚本;执行测试','编写脚本，执行测试'],
    ['参与系统维护,编写报告','主导系统维护，编写报告'],
  ])assert.equal(exactSourceQuote(source,quote),null,quote);
  for(const quote of ['', ' \n ',null,42,'甲'.repeat(801)])assert.equal(exactSourceQuote('甲',quote),null);
  assert.equal(exactSourceQuote(null,'甲'),null);
});

test('shared JD/review validation returns actual source text, not model-normalized punctuation',()=>{
  const resume='编写脚本,执行测试',jd='开发脚本，验证接口';
  const reviews=validateMatchingReviews({reviews:[{key:'a',verdict:'职责贴合',summary:'已有实践',conditions_note:'',matches:[{reason:'脚本实践',jd_evidence:'开发脚本,验证接口',resume_evidence:'编写脚本，执行测试'}],gaps:[]}]},[{key:'a',jd}],resume);
  assert.equal(reviews[0].matches[0].jd_evidence,jd);
  assert.equal(reviews[0].matches[0].resume_evidence,resume);
});

test('profile preparation saves real evidence after one response without correction or extra calls',async()=>{
  let calls=0;const source='使用脚本维护系统,配置监控告警';
  const service=createProfilePreparation({directory:directory(),legacy:{list:async()=>[]},modelFactory:()=>({request:async()=>{calls++;return profile('使用脚本维护系统，配置监控告警');},status:async()=>({usage:{requests:calls}})})});
  const state={},result=await service.prepare({state,body:{message:'建立个人画像',resume:source},selection:{action:'create'}});
  assert.equal(result.status,'ready');assert.equal(calls,1);
  const saved=await service.library.get(result.current.profile_id);
  assert.equal(saved.profile.skills[0].evidence,source);assert.equal(saved.sources[0].text,source);
});

test('real mismatch gets one correction then stops without saving or changing the previous profile',async()=>{
  let calls=0;const source='负责部署,不负责模型训练';
  const service=createProfilePreparation({directory:directory(),legacy:{list:async()=>[]},modelFactory:()=>({request:async(_prompt,input)=>{calls++;if(calls===2)assert.equal(input.validation_feedback.invalid_evidence.length,1);return profile('负责部署，负责模型训练');},status:async()=>({usage:{requests:calls}})})});
  const old=await service.library.create({name:'旧画像',role:'维护',profile:profile(source)});
  const state={workspace:{profileId:old.profile_id,profileVersion:old.version}},before=structuredClone(state);
  const result=await service.prepare({state,body:{message:'替换画像',resume:source},selection:{action:'replace',profile_id:old.profile_id}});
  assert.equal(result.status,'failed');assert.equal(calls,2);assert.equal(result.usage.requests,2);
  assert.match(result.message,/原有效画像保留/);assert.doesNotMatch(result.message,/不自动重试/);
  assert.equal((await service.library.get(old.profile_id)).version,old.version);assert.deepEqual(state,before);
});

test('transport failure is not retried and creates no profile',async()=>{
  let calls=0;const service=createProfilePreparation({directory:directory(),legacy:{list:async()=>[]},modelFactory:()=>({request:async()=>{calls++;throw Error('连接中断');},status:async()=>({usage:{requests:calls}})})});
  const result=await service.prepare({state:{},body:{message:'建立画像',resume:'维护系统,编写脚本'},selection:{action:'create'}});
  assert.equal(result.status,'failed');assert.equal(calls,1);assert.deepEqual(await service.library.list(),[]);
});
