import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {collectionStatusLabel,collectionTaskSummary} from '../job_collector_ui/public/collection-progress.js';

const root=path.resolve(import.meta.dirname,'..'),baseDir='E:/Codex/work/20261207-task-lifecycle';
const out='E:/Codex/outputs/2026-12-07-采集状态一致性';
await fs.mkdir(baseDir,{recursive:true});await fs.mkdir(out,{recursive:true});
const dir=await fs.mkdtemp(path.join(baseDir,'http-')),dataDir=path.join(dir,'data'),release=path.join(dir,'release');
const loader=path.join(dir,'loader.mjs'),adaptive=path.join(dir,'adaptive.mjs'),store=path.join(dir,'store.mjs');
await fs.writeFile(adaptive,`import fs from 'node:fs/promises';export async function runAdaptiveCollection(){while(!await fs.stat(${JSON.stringify(release)}).catch(()=>null))await new Promise(r=>setTimeout(r,20));return {reason:'scope_finished'};}`);
await fs.writeFile(store,`export * from ${JSON.stringify(pathToFileURL(path.join(root,'work/unified_collection_store.mjs')).href)};export async function updateUnifiedDataset(){throw Object.assign(Error('数据盘空间不足（隔离故障注入）'),{code:'ENOSPC'});}`);
await fs.writeFile(loader,`export async function resolve(s,c,next){const routes={'../work/collection_search_queue.mjs':${JSON.stringify(pathToFileURL(adaptive).href)},'../work/unified_collection_store.mjs':${JSON.stringify(pathToFileURL(store).href)}};if(c.parentURL?.endsWith('/server.mjs')&&routes[s])return {url:routes[s],shortCircuit:true};return next(s,c);}`);
const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
const base='http://127.0.0.1:'+port;let child,logs='',browser;
function start(){child=spawn(process.execPath,['--experimental-loader',pathToFileURL(loader).href,'job_collector_ui/server.mjs',String(port)],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,TEMP:dir,TMP:dir,JOB_UI_DATA_DIR:dataDir,JOB_RESUME_MATCHING_DIR:path.join(dir,'matching'),JOB_ASSISTANT_SESSIONS_DIR:path.join(dir,'sessions'),JOB_UI_OPEN_BROWSER:'0',JOB_UI_START_WORKER:'0',JOB_TASK_OUTPUT_ROOT:path.join(dir,'outputs'),JOB_TASK_BACKUP_ROOT:path.join(dir,'backups')}});child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);}
async function stop(){if(!child||child.exitCode!==null)return;child.kill();await new Promise(r=>child.once('close',r));}
async function api(url,body){const r=await fetch(base+url,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});const data=await r.json();assert.ok(r.ok,JSON.stringify(data));return data;}
async function until(fn){for(let i=0;i<200;i++){const value=await fn().catch(()=>false);if(value)return value;await new Promise(r=>setTimeout(r,50));}throw Error('Timeout '+logs.slice(-3000));}
try{
 start();await until(()=>api('/api/state'));
 const {task}=await api('/api/tasks',{label:'状态一致性隔离测试',primaryKeyword:'测试',cities:['北京'],platforms:['iguopin'],collectUntilExhausted:true,adaptiveSearch:false});
 const url='/api/tasks/'+encodeURIComponent(task.id);
 // Start the real pipeline at finalization. No recruitment request is sent.
 await api(url+'/run',{stage:'all',resumeFrom:'finalize'});
 const preparing=await api(url);assert.equal(preparing.task.execution.active,true);assert.equal(preparing.task.execution.phase,'finalizing');
 assert.equal(collectionStatusLabel(preparing.task),'正在归集');assert.match(collectionTaskSummary(preparing.task),/采集请求已结束/);
 assert.equal((await api('/api/tasks')).activeCount,1);
 await fs.writeFile(release,'finish');
 const failed=await until(async()=>{const s=await api('/api/state'),t=s.tasks.find(t=>t.id===task.id);return s.activeCount===0&&t.status==='failed'?t:false;});
 assert.match(failed.message,/数据盘空间不足/);assert.equal(failed.execution.active,false);assert.equal(failed.execution.canPause,false);
 assert.equal(collectionStatusLabel(failed),'需处理');
 const paused=await api(url+'/pause',{});assert.equal(paused.alreadyStopped,true);assert.equal(paused.task.status,'failed');assert.match(paused.message,/数据盘空间不足/);
 browser=await chromium.launch({channel:'msedge',headless:true});const page=await browser.newPage({viewport:{width:1280,height:960}}),errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(base+'/tasks/'+encodeURIComponent(task.id));await page.locator('#detail h2').filter({hasText:'状态一致性隔离测试'}).waitFor();
 await page.locator('#detail .badge.failed').waitFor();assert.equal(await page.locator('#detail [data-action="pause"]').isVisible(),false);
 assert.match(await page.locator('#detail .detail-title p').innerText(),/数据盘空间不足/);
 await page.screenshot({path:path.join(out,'同步失败-显示需处理.png'),fullPage:true});assert.deepEqual(errors,[]);
 await browser.close();browser=null;await stop();
 // Reproduce the existing production residue and verify restart recovery.
 const taskFile=path.join(dataDir,'tasks.json'),saved=JSON.parse(await fs.readFile(taskFile,'utf8'));
 Object.assign(saved.find(t=>t.id===task.id),{status:'running',message:'多平台并发采集已完成',currentStage:'collection',pipeline:true});
 await fs.writeFile(taskFile,JSON.stringify(saved));start();await until(()=>api('/api/state'));
 const recovered=(await api(url)).task;assert.equal(recovered.status,'failed');assert.match(recovered.message,/数据盘空间不足/);assert.equal((await api('/api/state')).activeCount,0);
 await fs.writeFile(path.join(out,'验收结果.json'),JSON.stringify({passed:true,dir,checks:['真实流水线归集阶段保持活动状态','磁盘故障结束后状态持久化为failed','暂停竞态返回最新状态而非矛盾报错','前端展示需处理并隐藏暂停','重启修复历史running残留','不访问招聘网站'],browserErrors:errors},null,2));
 console.log('PASS pipeline disk-failure lifecycle, pause race, browser UI, restart recovery: '+out);
}finally{await browser?.close();await stop();await fs.writeFile(path.join(dir,'server.log'),logs);}
