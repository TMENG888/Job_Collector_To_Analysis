import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {connectManagedContext,managedBrowserState} from './managed_browser.mjs';
import {renderInterviewPanel} from '../job_collector_ui/public/interview-tools.js';
const root=process.env.JOB_TEST_WORK_DIR||'E:/Codex/work/2026-12-11-channel-controls/tests';
await fs.mkdir(root,{recursive:true});
const directory=await fs.mkdtemp(path.join(root,'browser-'));
process.env.JOB_BROWSER_PROFILE_ROOT=path.join(directory,'profiles');
const profile=path.join(process.env.JOB_BROWSER_PROFILE_ROOT,'job51');await fs.mkdir(profile,{recursive:true});
const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
let controlled,independent,connection,reopened,server;
try{
 controlled=await chromium.launchPersistentContext(profile,{channel:'msedge',headless:true,args:[`--remote-debugging-port=${port}`]});
 await controlled.addCookies([{name:'local_fixture',value:'keep',domain:'127.0.0.1',path:'/',expires:Math.floor(Date.now()/1000)+3600}]);
 independent=await chromium.launch({channel:'msedge',headless:true});const page=await independent.newPage();
 const endpoint=`http://127.0.0.1:${port}`,version=await fetch(endpoint+'/json/version').then(r=>r.json());
 await fs.writeFile(path.join(process.env.JOB_BROWSER_PROFILE_ROOT,'job51.browser.json.active'),JSON.stringify({platform:'job51',profile_dir:profile,state:'open',host_pid:process.pid,endpoint,browser_ws:version.webSocketDebuggerUrl,session_id:randomUUID()}));
 connection=await connectManagedContext('job51',{existingOnly:true});
 const unowned=await connectManagedContext('job51',{lease:false,existingOnly:true});await assert.rejects(unowned.closeManagedWindow(),/租约/);await unowned.close();
 assert.equal((await connection.closeManagedWindow()).closed,true);await connection.close();connection=null;
 assert.equal(await managedBrowserState('job51'),null);assert.equal(independent.isConnected(),true);
 await controlled.close();controlled=null;
 reopened=await chromium.launchPersistentContext(profile,{channel:'msedge',headless:true});assert.ok((await reopened.cookies()).some(c=>c.name==='local_fixture'&&c.value==='keep'));await reopened.close();reopened=null;
 const task={id:'test',status:'running',interviews:{enabled:true,status:'blocked',candidates:1,details:0}},calls=[];
 const css=await fs.readFile(new URL('../job_collector_ui/public/interview-tools.css',import.meta.url),'utf8');
 server=http.createServer(async(req,res)=>{
  if(req.url==='/interview-tools.js'){res.setHeader('content-type','text/javascript');return res.end(await fs.readFile(new URL('../job_collector_ui/public/interview-tools.js',import.meta.url)));}
  res.setHeader('content-type','text/html; charset=utf-8');res.end(`<style>body{font-family:Arial;margin:20px}button{padding:12px}${css}</style><main>${renderInterviewPanel(task,{number:String,escapeHtml:String})}</main><dialog id="interviewConfig"><form id="interviewConfigForm"><div id="interviewConfigError"></div></form></dialog><dialog id="interviewRanking"><div id="interviewRankingBody"></div><div id="interviewRankingStatus"></div></dialog><script type="module">import {installInterviewTools,renderInterviewPanel} from '/interview-tools.js';const task=${JSON.stringify(task)};window.calls=[];installInterviewTools({api:async(url,opts)=>{const action=JSON.parse(opts.body).action;window.calls.push(action);await new Promise(r=>setTimeout(r,150));task.interviews.status=action==='resume'?'running':'paused';return {message:'ok'}},toast:()=>{},getTask:()=>task,refresh:async()=>{document.querySelector('main').innerHTML=renderInterviewPanel(task,{number:String,escapeHtml:String})},number:String,escapeHtml:String});</script>`);
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.locator('[data-interview="resume"]').click();await page.locator('[data-interview="pause"]').waitFor();await page.locator('[data-interview="pause"]').click();await page.locator('[data-interview="resume"]').waitFor();
 assert.deepEqual(await page.evaluate(()=>window.calls),['resume','pause']);
 for(const width of [1050,390]){await page.setViewportSize({width,height:650});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(directory,`panel-${width}.png`)});}
 console.log(JSON.stringify({passed:true,closedOnlyOwnedBrowser:true,cookiesRetained:true,controls:['resume','pause'],screenshots:directory}));
}finally{await connection?.close().catch(()=>{});await controlled?.close().catch(()=>{});await reopened?.close().catch(()=>{});await independent?.close().catch(()=>{});if(server)await new Promise(r=>server.close(r));}
