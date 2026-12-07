import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';

const root=path.resolve(import.meta.dirname,'..');
const baseDir='E:/Codex/work/2026-11-30-channel-pause',out='E:/Codex/outputs/2026-11-30-平台独立暂停';
await fs.mkdir(baseDir,{recursive:true});await fs.mkdir(out,{recursive:true});
const dir=await fs.mkdtemp(path.join(baseDir,'http-')),preload=path.join(dir,'fixture.mjs');
const log=path.join(dir,'requests.jsonl'),release=path.join(dir,'release');
// Only the collector child gets synthetic platform responses. UI/server/API
// and scheduler are real; no recruitment website receives a test request.
await fs.writeFile(preload,`
import fs from 'node:fs/promises';
if(process.argv[1]?.replaceAll('\\\\','/').endsWith('/collect_public_job_platforms.mjs')){
 globalThis.fetch=async(url,options)=>{
  const u=new URL(url),json=body=>Response.json(body);
  await fs.appendFile(${JSON.stringify(log)},JSON.stringify({path:u.pathname,page:u.searchParams.get('page'),at:Date.now()})+'\\n');
  if(u.pathname==='/app/interns/search/v2'){
   const page=Number(u.searchParams.get('page')||1);
   if(page===1)while(!await fs.stat(${JSON.stringify(release)}).catch(()=>null))await new Promise(r=>setTimeout(r,50));
   return json({code:100,msg:{total:2,pageNumber:1,data:[{uuid:'inn_pause'+page,name:'数据采集实习生',city:'全国',cname:'隔离测试公司'}]}});
  }
  if(u.pathname.endsWith('/api/interns/v3.0/interns/info/wxz'))return json({code:100,msg:{iname:'数据采集实习生',info:'负责数据采集和质量检查',cname:'隔离测试公司'}});
  if(u.hostname==='gp-api.iguopin.com'){
   const page=JSON.parse(typeof options.body==='string'?options.body:new TextDecoder().decode(options.body)).search.page;
   return json({data:{total:2,page_size:1,list:[{job_id:'gp_'+page,job_name:'数据采集工程师',company_name:'隔离测试公司',job_description:'负责数据采集和质量检查'}]}});
  }
  throw Error('Unexpected test endpoint: '+u.origin+u.pathname);
 };
}
`);
const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
const child=spawn(process.execPath,['job_collector_ui/server.mjs',String(port)],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,TEMP:dir,TMP:dir,NODE_OPTIONS:`--import=${pathToFileURL(preload).href}`,JOB_UI_DATA_DIR:path.join(dir,'data'),JOB_UI_OPEN_BROWSER:'0',JOB_UI_START_WORKER:'0',JOB_TASK_OUTPUT_ROOT:path.join(dir,'outputs'),JOB_TASK_BACKUP_ROOT:path.join(dir,'backups')}});
let logs='',browser,task;
child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
const base='http://127.0.0.1:'+port;
async function api(route,body){const r=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});const value=await r.json();assert.ok(r.ok,JSON.stringify(value));return value;}
async function until(check,label){const start=Date.now();while(Date.now()-start<45000){const result=await check();if(result)return result;await new Promise(r=>setTimeout(r,150));}throw Error('Timeout '+label+'\n'+logs.slice(-4000));}
async function requests(){return (await fs.readFile(log,'utf8').catch(()=>'' )).trim().split('\n').filter(Boolean).map(JSON.parse);}
try{
 await until(()=>api('/api/tasks').catch(()=>false),'server');
 ({task}=await api('/api/tasks',{label:'独立暂停验收（模拟网站）',primaryKeyword:'数据采集',keywords:['数据采集'],cities:['全国'],platforms:['shixiseng','iguopin'],collectUntilExhausted:true,adaptiveSearch:false}));
 // Task config location is obtained from this isolated server's own task store.
 const store=JSON.parse(await fs.readFile(path.join(dir,'data','tasks.json'),'utf8'));
 const stored=(Array.isArray(store)?store:store.tasks).find(t=>t.id===task.id);
 const actualConfig=JSON.parse(await fs.readFile(stored.publicConfigPath,'utf8'));
 actualConfig.keywords=['数据采集'];actualConfig.request={attempts:1,minimumIntervalMs:1,jitterMs:0,concurrency:2};
 actualConfig.interviews={enabled:false};
 for(const [key,value]of Object.entries(actualConfig.platforms)){value.enabled=['shixiseng','iguopin'].includes(key);if(value.enabled){value.cities=[{name:'全国',code:'0'}];value.maxPages=2;value.maxRows=2;}}
 await fs.writeFile(stored.publicConfigPath,JSON.stringify(actualConfig));
 await api(`/api/tasks/${task.id}/run`,{stage:'public'});
 await until(async()=>(await requests()).some(r=>r.path==='/app/interns/search/v2'),'first request');
 browser=await chromium.launch({channel:'msedge',headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1050},reducedMotion:'reduce'});
 const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(base+'/tasks/'+task.id);
 const pause=page.locator('[data-action="session-pause-shixiseng"]');await pause.waitFor({state:'visible'});
 await pause.click();
 await until(async()=>{const t=(await api('/api/tasks/'+task.id)).task;return t.channelControls.shixiseng.state==='pausing';},'pause accepted');
 await fs.writeFile(release,'continue current request');
 const paused=await until(async()=>{const t=(await api('/api/tasks/'+task.id)).task;return t.channelControls.shixiseng.state==='paused'&&t.channelControls.iguopin.state==='completed'?t:false;},'only selected channel paused');
 assert.equal((await requests()).filter(r=>r.path==='/app/interns/search/v2').length,1);
 const checkpoint=JSON.parse(await fs.readFile(path.join(task.outputDir,'断点数据','shixiseng_数据采集_全国.json'),'utf8'));
 assert.equal(checkpoint.lastListPage,1);assert.equal(checkpoint.list.length,1);assert.equal(checkpoint.listComplete,false);
 const resume=page.locator('[data-action="session-resume-shixiseng"]');await resume.waitFor({state:'visible',timeout:15000});
 await page.screenshot({path:path.join(out,'平台独立暂停-桌面.png'),fullPage:true});
 await page.setViewportSize({width:430,height:932});await page.screenshot({path:path.join(out,'平台独立暂停-窄屏.png'),fullPage:true});await page.setViewportSize({width:1440,height:1050});
 await resume.click();
 const finished=await until(async()=>{const t=(await api('/api/tasks/'+task.id)).task;return t.status!=='running'&&t.status!=='stopping'&&t.metrics.knowledgeRows===4?t:false;},'resume and finish');
 const calls=await requests();assert.deepEqual(calls.filter(r=>r.path==='/app/interns/search/v2').map(r=>r.page),['1','2']);
 assert.equal(calls.filter(r=>r.path==='/api/jobs/v1/recom-job').length,2);
 assert.deepEqual(errors,[]);
 const invalid=await fetch(base+`/api/tasks/${task.id}/channels/shixiseng/pause`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(invalid.status,409);
 await fs.writeFile(path.join(out,'隔离端到端结果.json'),JSON.stringify({passed:true,fixture:'真实服务与采集器，模拟网站响应；未访问招聘网站',dir,port,taskId:task.id,paused:paused.channelControls,pausedRows:paused.metrics.knowledgeRows,finishedRows:finished.metrics.knowledgeRows,calls,browserErrors:errors},null,2));
 console.log('PASS real server + real collector IPC + browser pause/resume: A stopped after page 1; B completed; resumed A page 2; four unique rows. '+out);
}finally{
 await browser?.close();
 // Only stop this test's own task/process, never the live 8789 service.
 if(task)try{const t=(await api('/api/tasks/'+task.id)).task;if(t.status==='running')await api(`/api/tasks/${task.id}/pause`,{});}catch{}
 await fs.writeFile(path.join(dir,'server.log'),logs);child.kill();
}
