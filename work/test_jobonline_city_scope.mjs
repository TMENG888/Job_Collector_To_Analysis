import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {test} from 'node:test';
import {jobonlineCityConfig,zhaopinCities} from './collection_cities.mjs';
import {prepareStructuredCollection} from './structured_collection_plan.mjs';
import {readCollectionSearchQueue} from './collection_search_queue.mjs';

async function fixture(cities,settings={}){
  const outputDir=await fs.mkdtemp(path.join(os.tmpdir(),'jobonline-city-scope-'));
  const task={id:'scope-test',cities,platforms:['jobonline','zhaopin'],keywords:['智能体'],primaryKeyword:'智能体',targetRows:8000,outputDir,publicConfigPath:path.join(outputDir,'public.json')};
  const config={task_id:task.id,keywords:task.keywords,platforms:{jobonline:{enabled:true,cities:[{name:'全国',code:''}],maxRows:1000,maxPages:30,totalMaxRows:8000,...settings},zhaopin:{enabled:true,cities:cities.map(name=>({name,code:zhaopinCities[name]})),maxRows:50000}}};
  await fs.writeFile(task.publicConfigPath,JSON.stringify(config));
  return {task,config,load:async()=>JSON.parse(await fs.readFile(task.publicConfigPath,'utf8'))};
}

test('48城仅就业在线过滤为30城，其他平台、任务范围及限额保留',async()=>{
  const {task,config,load}=await fixture(Object.keys(zhaopinCities)),original=structuredClone(task.cities);
  const cp=path.join(task.outputDir,'checkpoint.json');await fs.writeFile(cp,'preserve-checkpoint');
  const plan=await prepareStructuredCollection(task),saved=await load();
  assert.equal(saved.platforms.jobonline.cities.length,30);assert.equal(plan.cityCoverage.jobonline.skipped.length,18);
  assert.deepEqual(saved.platforms.zhaopin,config.platforms.zhaopin);assert.deepEqual(task.cities,original);
  for(const k of ['maxRows','maxPages','totalMaxRows'])assert.equal(saved.platforms.jobonline[k],config.platforms.jobonline[k]);
  assert.equal(await fs.readFile(cp,'utf8'),'preserve-checkpoint');assert.match(plan.warnings[0],/太原.*洛阳/);
  const queue=await readCollectionSearchQueue(task,{rateStateDir:null});
  assert.equal(queue.filter(c=>c.platform==='jobonline').length,30);assert.equal(queue.filter(c=>c.platform==='zhaopin').length,48);
  assert(queue.filter(c=>c.platform==='jobonline').every(c=>c.city.code&&c.city.name!=='全国'));
});
test('混合城市只跳过未配置项，既不回退全国也不扩展成全部支持城市',async()=>{
  const {task,load}=await fixture(['深圳','太原']);await prepareStructuredCollection(task);
  const s=(await load()).platforms.jobonline;assert.deepEqual(s.cities,[{name:'深圳',code:'440300'}]);assert.deepEqual(s.cityCoverage.skipped,['太原']);
});
test('全无映射时关闭就业在线执行，其他渠道仍进入调度队列',async()=>{
  const {task,load}=await fixture(['太原','南宁']);const p=await prepareStructuredCollection(task),s=(await load()).platforms.jobonline;
  assert.equal(s.enabled,false);assert.equal(s.cityScopeDisabled,true);assert.deepEqual(s.cities,[]);
  assert(!p.channels.some(c=>c.key==='jobonline'));assert(p.channels.some(c=>c.key==='zhaopin'));
  const queue=await readCollectionSearchQueue(task,{rateStateDir:null});assert.equal(queue.length,2);assert(queue.every(c=>c.platform==='zhaopin'));
  assert.match(p.warnings[0],/没有可执行城市/);
});
test('自动因城市禁用的渠道可在改成支持城市后恢复',async()=>{
  const {task,load}=await fixture(['太原']);await prepareStructuredCollection(task);task.cities=['北京'];
  const p=await prepareStructuredCollection(task),s=(await load()).platforms.jobonline;
  assert.equal(s.enabled,true);assert.equal(s.cityScopeDisabled,false);assert.deepEqual(s.cities,[{name:'北京',code:'110100'}]);assert.deepEqual(p.warnings,[]);
});
test('用户主动禁用就业在线不被重新启用',async()=>{
  const {task,config,load}=await fixture(['深圳'],{enabled:false});await prepareStructuredCollection(task);
  assert.deepEqual((await load()).platforms.jobonline,config.platforms.jobonline);
});
test('重复准备不反复改配置，但每次仍披露未覆盖城市',async()=>{
  const {task}=await fixture(['北京','太原']);const a=await prepareStructuredCollection(task),before=await fs.readFile(task.publicConfigPath,'utf8'),b=await prepareStructuredCollection(task);
  assert.equal(await fs.readFile(task.publicConfigPath,'utf8'),before);assert.deepEqual(b.changes,[]);assert.deepEqual(a.warnings,b.warnings);
});
test('新建配置也使用相同过滤规则，去重且不把原型属性当城市',()=>{
  const c=jobonlineCityConfig({maxRows:100},['深圳','深圳','太原','constructor']);
  assert.deepEqual(c.cities,[{name:'深圳',code:'440300'}]);assert.deepEqual(c.cityCoverage.skipped,['太原','constructor']);assert.equal(c.maxRows,100);
});
