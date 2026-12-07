import assert from 'node:assert/strict';
import {createCollectionControl} from './job_assistant_collection.mjs';
import {zhaopinCities} from './collection_cities.mjs';

const cities=Object.keys(zhaopinCities),message='帮我爬取下项目经理岗位数据';
let requests=0,passed=0;
const control=createCollectionControl({baseUrl:'http://127.0.0.1:8789',getCities:()=>cities,fetcher:async()=>{requests++;throw new Error('准备方案不得调用采集接口');}});
const args={action:'create_start',city_scope:'all',keywords:['项目经理'],label:'项目经理岗位采集',pace:'safe',platform_scope:'all'};
const check=async(name,fn)=>{await fn();passed++;console.log('PASS '+name);};
const prepare=(extra={},state={},text=message)=>control.prepare({...args,...extra},state,text);

await check('复现日志参数：all省略cities生成全部支持城市的确认卡',async()=>{
  const r=await prepare();assert.deepEqual(r.action.config.cities,cities);assert.equal(r.action.config.city_scope,'all');assert.equal(r.action.status,'pending');
});
await check('all附带子集仍由后台展开',async()=>assert.deepEqual((await prepare({cities:['广州']})).action.config.cities,cities));
await check('all附带等长重复列表不能漏城',async()=>assert.deepEqual((await prepare({cities:Array(cities.length).fill('广州')})).action.config.cities,cities));
await check('selected单城',async()=>assert.deepEqual((await prepare({city_scope:'selected',cities:['广州']})).action.config.cities,['广州']));
await check('selected多城去重',async()=>assert.deepEqual((await prepare({city_scope:'selected',cities:['广州','深圳','广州']})).action.config.cities,['广州','深圳']));
await check('selected缺失或空列表拒绝',async()=>{
  for(const value of [undefined,[],null,'广州'])await assert.rejects(prepare({city_scope:'selected',cities:value}),/非空cities/);
});
await check('selected未知城市拒绝',async()=>assert.rejects(prepare({city_scope:'selected',cities:['火星']}),/支持范围/));
await check('非法scope拒绝',async()=>assert.rejects(prepare({city_scope:'unknown'}),/城市范围/));
await check('只提供列表按指定城市处理',async()=>{const r=await prepare({city_scope:undefined,cities:['深圳']});assert.deepEqual(r.action.config.cities,['深圳']);assert.equal(r.action.config.city_scope,'selected');});
await check('两个字段均省略才使用原默认六城',async()=>assert.deepEqual((await prepare({city_scope:undefined})).action.config.cities,['北京','上海','广州','深圳','杭州','成都']));
await check('提供空列表不能悄悄使用默认城市',async()=>assert.rejects(prepare({city_scope:undefined,cities:[]}),/支持范围/));
await check('用户明确广州深圳优先于模型all',async()=>{const r=await prepare({}, {},message+'，只采广州和深圳');assert.deepEqual(new Set(r.action.config.cities),new Set(['广州','深圳']));assert.equal(r.action.config.city_scope,'selected');});
await check('用户明确全部城市优先于模型子集',async()=>assert.deepEqual((await prepare({city_scope:'selected',cities:['广州']},{},message+'，全部城市')).action.config.cities,cities));
await check('全城草稿缩小到广州后保持selected',async()=>{
  const state={};await prepare({},state);const r=await prepare({},state,'城市改为广州');assert.deepEqual(r.action.config.cities,['广州']);assert.equal(r.action.config.city_scope,'selected');
});
await check('全城草稿删除广州不被all重新补回',async()=>{
  const state={};await prepare({},state);const r=await prepare({},state,'城市去掉广州');assert.deepEqual(r.action.config.cities,cities.filter(c=>c!=='广州'));assert.equal(r.action.config.city_scope,'selected');
});
await check('仅修改节奏不能扩大原指定城市',async()=>{
  const state={};await prepare({city_scope:'selected',cities:['广州']},state);const r=await prepare({},state,'节奏改为保守');assert.deepEqual(r.action.config.cities,['广州']);assert.equal(r.action.config.city_scope,'selected');
});
await check('校验失败保留已有待确认卡片',async()=>{
  const state={};await prepare({},state);const before=structuredClone(state);await assert.rejects(prepare({city_scope:'selected',cities:[]},state));assert.deepEqual(state,before);
});
assert.equal(requests,0);
console.log(`PASS ${passed} city-scope cases; supported cities=${cities.length}; crawler API requests=0`);
