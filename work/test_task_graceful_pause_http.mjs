import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';

const root=path.resolve(import.meta.dirname,'..');
const baseDir='E:/Codex/work/20261202-task-graceful-pause',out='E:/Codex/outputs/2026-12-02-平滑暂停验收';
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
   
   return json({code:100,msg:{total:3,pageNumber:1,data:[1,2,3].map(i=>({uuid:'inn_pause'+i,name:'数据采集实习生',city:'全国',cname:'隔离测试公司'}))}});
  }
  if(u.pathname.endsWith('/api/interns/v3.0/interns/info/wxz')){while(!await fs.stat(${JSON.stringify(release)}).catch(()=>null))await new Promise(r=>setTimeout(r,50));return json({code:100,msg:{iname:'数据采集实习生',info:'负责数据采集和质量检查',cname:'隔离测试公司'}});}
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
 ({task}=await api('/api/tasks',{label:'整任务平滑暂停验收（模拟网站）',primaryKeyword:'数据采集',keywords:['数据采集'],cities:['全国'],platforms:['shixiseng'],collectUntilExhausted:true,adaptiveSearch:false}));
 const store=JSON.parse(await fs.readFile(path.join(dir,'data','tasks.json'),'utf8'));
 const stored=(Array.isArray(store)?store:store.tasks).find(t=>t.id===task.id);
 const config=JSON.parse(await fs.readFile(stored.publicConfigPath,'utf8'));
 config.keywords=['数据采集'];config.request={attempts:1,minimumIntervalMs:1,jitterMs:0,concurrency:2};config.interviews={enabled:false};
 for(const [key,value]of Object.entries(config.platforms)){value.enabled=key==='shixiseng';if(value.enabled){value.cities=[{name:'全国',code:'0'}];value.maxPages=1;value.maxRows=3;}}
 await fs.writeFile(stored.publicConfigPath,JSON.stringify(config));
 await api(`/api/tasks/${task.id}/run`,{stage:'public'});
 const detailPath='/proxy-prefix/new-intern-api-host/api/interns/v3.0/interns/info/wxz';
 await until(async()=>(await requests()).some(r=>r.path===detailPath),'in-flight detail');
 const accepted=await api(`/api/tasks/${task.id}/pause`,{});assert.match(accepted.message,/在途/);
 await new Promise(r=>setTimeout(r,200));
 assert.equal((await api('/api/tasks/'+task.id)).task.status,'stopping');
 await fs.writeFile(release,'finish current response');
 const paused=await until(async()=>{const t=(await api('/api/tasks/'+task.id)).task;return t.status==='paused'?t:false;},'drain and persist');
 assert.equal((await requests()).filter(r=>r.path===detailPath).length,1);
 const checkpoint=JSON.parse(await fs.readFile(path.join(task.outputDir,'断点数据','shixiseng_数据采集_全国.json'),'utf8'));
 assert.equal(Object.values(checkpoint.details).filter(r=>r.ok).length,1);
 assert.equal(paused.metrics.jobStats.rows,3);assert.equal(paused.metrics.jobStats.pendingDetails,2);
 browser=await chromium.launch({channel:'msedge',headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1050},reducedMotion:'reduce'});const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(base+'/tasks/'+task.id);await page.getByRole('heading',{name:'岗位数据',exact:true}).waitFor();
 assert.ok(await page.getByText('待补详情',{exact:true}).count());
 await page.screenshot({path:path.join(out,'暂停后-待补详情.png'),fullPage:true});
 await page.setViewportSize({width:430,height:932});await page.screenshot({path:path.join(out,'暂停后-窄屏.png'),fullPage:true});
 await api(`/api/tasks/${task.id}/run`,{stage:'public'});
 const finished=await until(async()=>{const t=(await api('/api/tasks/'+task.id)).task;return t.status!=='running'&&t.status!=='stopping'&&t.metrics.jobStats?.pendingDetails===0?t:false;},'resume remaining details');
 assert.equal(finished.metrics.jobStats.rows,3);assert.equal((await requests()).filter(r=>r.path===detailPath).length,3);
 assert.deepEqual(errors,[]);
 await fs.writeFile(path.join(out,'隔离端到端结果.json'),JSON.stringify({passed:true,fixture:'真实HTTP服务、采集器、SQLite和浏览器；网站响应模拟；不访问外站',taskId:task.id,dir,paused:{rows:3,pendingDetails:2},finished:{rows:3,pendingDetails:0},requests:await requests(),browserErrors:errors},null,2));
 console.log('PASS whole-task pause drains detail + persists + renders pending count + resumes two missing details: '+out);
}finally{
 await fs.writeFile(release,'release fixture on error');await browser?.close();
 if(task)try{const t=(await api('/api/tasks/'+task.id)).task;if(t.status==='running')await api(`/api/tasks/${task.id}/pause`,{});}catch{}
 await fs.writeFile(path.join(dir,'server.log'),logs);child.kill();
}
