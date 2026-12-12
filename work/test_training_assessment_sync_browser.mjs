import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output=path.resolve(process.argv[2]||'E:/Codex/outputs/20261212-readiness-sync');await fs.mkdir(output,{recursive:true});
const id='waiting-training-fixture',jobId='original-job';
const original={id:'initial-action',operation:'training',jobId,role:'通用工程',status:'submitted',message:'已提交训练',receipt:{id:jobId,message:'已提交训练'}};
let artifact={id:'artifact',jobId,kind:'training',role:'通用工程',title:'通用工程 · 分类器训练',status:'awaiting_confirmation',message:'疑似数据 13,071 条，已达标。待确认继续训练。',run:{status:'awaiting_confirmation',schemaId:'approved',sourceRows:1000,sampleCount:500,createdAt:'2026-12-11T02:44:19Z',updatedAt:'2026-12-11T02:45:23Z'}};
let actions=[original],posts=0;
const rows=[{message:'训练通用工程分类器',turn:{turnId:'initial',conversationId:id,answer:'已提交训练',result:{mode:'workspace',action:original},trace:[]}}];
const metadata=()=>({id,title:'等待索引训练恢复',updated:1,turn_count:rows.length});
const json=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
const server=http.createServer(async(req,res)=>{try{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/api/assistant/context')return json(res,{knowledge:true,assistant_flow_version:12,model:{configured:false}});
 if(u.pathname==='/api/assistant/sessions')return json(res,{persistent:true,sessions:[metadata()]});
 if(u.pathname==='/api/assistant/session')return json(res,{...metadata(),turns:rows});
 if(u.pathname==='/api/assistant/workspace')return json(res,{conversationId:id,actions,artifacts:[artifact],capabilities:{taskControls:true}});
 if(u.pathname==='/api/assistant/continuation')return json(res,{managed:true,preparations:[],automaticTurns:[]});
 if(req.method==='POST'){
  const chunks=[];for await(const c of req)chunks.push(c);const b=JSON.parse(Buffer.concat(chunks));
  if(u.pathname==='/api/assistant/workspace/artifact')return json(res,{item:artifact});
  if(u.pathname==='/api/assistant/workspace/prepare'){
   assert.equal(b.artifactId,artifact.id);assert.equal(b.operation,'resume_training');posts++;
   const a={id:'resume',operation:'resume_training',jobId,status:'pending',role:'通用工程',title:'继续训练',message:'重新核验并继续原任务？'};actions=[original,a];
   const t={turnId:'prepare',conversationId:id,answer:a.message,result:{mode:'workspace',action:a},trace:[]};rows.push({message:'继续训练',turn:t});return json(res,t);
  }
  if(u.pathname==='/api/assistant/workspace/action'){
   assert.equal(b.decision,'confirm');posts++;
   const a={...actions[1],status:'submitted',receipt:{id:jobId,message:'已从原任务继续'}};actions=[original,a];
   artifact={...artifact,status:'labeling',message:'Qwen 已标注 17 / 500 条',run:{...artifact.run,status:'labeling',runId:'run',progress:{done:17,total:500,phase:'标注'}}};
   const t={turnId:'receipt',conversationId:id,answer:a.receipt.message,result:{mode:'workspace',action:a},trace:[]};rows.push({message:'确认继续',turn:t});return json(res,t);
  }
 }
 if(u.pathname.startsWith('/api/'))return json(res,{});
 const file=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));
 if(path.relative(root,file).startsWith('..'))throw Error('Invalid path');
 let content=await fs.readFile(file);
 if(file.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
 res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream')+'; charset=utf-8'});res.end(content);
}catch(e){json(res,{error:e.message},500);}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1366,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(x=>localStorage.setItem('job-assistant-active-session-v1',x),id);
 await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);
 const inline=page.locator('#assistantMessages [data-workspace-task="artifact"]');await inline.waitFor();
 assert.match(await inline.innerText(),/待确认继续训练/);
 await page.locator('[data-workspace-status]').getByText('1 项任务待处理').waitFor();
 await inline.locator('[data-workspace-artifact]').click();
 const panel=page.locator('#careerResultPanel');
 await panel.locator('[data-stage="drafting"][data-stage-state="completed"]').waitFor();
 await panel.locator('[data-stage="retrieving"][data-stage-state="completed"]').waitFor();
 assert.equal(await panel.locator('[data-cw-task-control="cancel_training"]').count(),0);
 assert.doesNotMatch(await panel.innerText(),/15391|等待数据准备/);
 await page.setViewportSize({width:900,height:760});
 await page.screenshot({path:path.join(output,'ready-narrow.png')});
 await page.setViewportSize({width:1366,height:900});
 await page.screenshot({path:path.join(output,'ready.png')});
 await panel.getByRole('button',{name:'继续训练',exact:true}).click();
 await panel.locator('[data-workspace-action="resume"][data-decision="confirm"]').click();
 await page.waitForFunction(()=>document.querySelector('#assistantMessages [data-workspace-task="artifact"]')?.dataset.taskStatus==='labeling');
 await inline.locator('[data-workspace-artifact]').click();
 await panel.getByText('标注 17 / 500 条（3.4%）',{exact:true}).waitFor();
 assert.match(await page.locator('[data-workspace-status]').innerText(),/1 个任务执行中/);
 assert.equal(posts,2);assert.equal(await page.locator('#assistantMessages .assistant-message-assistant').count(),1);
 await page.screenshot({path:path.join(output,'resumed.png')});
 await page.reload();await page.locator('#assistantMessages [data-task-status="labeling"]').waitFor();
 assert.equal(await page.locator('#assistantMessages .assistant-message-assistant').count(),1);assert.deepEqual(errors,[]);
 console.log('PASS: paused state, preserved schema step, confirmed original-job resume, live count, history replay');
}finally{await browser.close();await new Promise(r=>server.close(r));}
