import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
const root=path.resolve(import.meta.dirname,'../job_collector_ui/public'),out='E:/Codex/outputs/2026-11-27-已发送附件卡片';await fs.mkdir(out,{recursive:true});
const id='00000000-0000-4000-8000-000000000027',calls=[],pending=[],errors=[],history=[];
const json=(res,v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(v));};
const session={id,title:'输入框交互测试',updated:1,turn_count:0};
const server=http.createServer(async(req,res)=>{try{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/api/assistant/sessions')return json(res,{persistent:true,sessions:history.length?[session]:[]});
 if(u.pathname==='/api/assistant/context')return json(res,{assistant_flow_version:12,image_ocr:true,knowledge:true,candidate_rows:32,indexed_jobs:32,model:{configured:true,provider:'DeepSeek',model:'deepseek-flash'}});
 if(u.pathname==='/api/assistant/workspace')return json(res,{actions:[],artifacts:[],running:false,capabilities:{}});
 if(u.pathname==='/api/assistant/continuation')return json(res,{managed:true,pending:false,automaticTurns:[]});
 if(req.method==='POST'){const parts=[];for await(const p of req)parts.push(p);const body=JSON.parse(Buffer.concat(parts));
  if(u.pathname==='/api/assistant/attachment'){const image=/\.png$/.test(body.filename);return json(res,{filename:body.filename,text:image?'智能体开发实习\nPython / LangGraph / FastAPI':'Python与Playwright采集项目，负责接口和断点续跑。',kind:image?'image':'document',pages:1,usage:{estimate:.0015}});}
  if(u.pathname==='/api/assistant/chat'){calls.push(body);pending.push(res);return;}
  return json(res,{...session,turns:history});
 }
 const file=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));if(!file.startsWith(root+path.sep)&&file!==path.join(root,'index.html'))return json(res,{},403);
 let content=await fs.readFile(file);if(file.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
 res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream')+'; charset=utf-8'});res.end(content);
 }catch(e){json(res,{error:e.message},500);}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});page.on('pageerror',e=>errors.push(e.message));
 const imagePage=await browser.newPage({viewport:{width:760,height:360}});await imagePage.setContent('<meta charset="utf-8"><style>body{font-family:Microsoft YaHei;background:#f4f6f8;padding:30px;color:#202b34}h1{font-size:34px}p{font-size:23px}</style><h1>智能体开发实习</h1><p>Python / LangGraph / FastAPI</p><p>项目：RAG知识库与工具调用</p><p>这是OCR功能验证样本，不是真实简历。</p>');await imagePage.screenshot({path:path.join(out,'ocr-验证样本.png')});await imagePage.close();
 await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);await page.locator('#assistantAttach').waitFor();
 const doc={name:'智能体开发实习简历.pdf',mimeType:'application/pdf',buffer:Buffer.from('fixture only')};
 await page.locator('#assistantResumeFile').setInputFiles(doc);await page.locator('.assistant-file-card').waitFor();
 await page.locator('#assistantResumeFile').setInputFiles(path.join(out,'ocr-验证样本.png'));await page.waitForFunction(()=>document.querySelectorAll('.assistant-file-card').length===2);
 await page.locator('#assistantResumeFile').setInputFiles({name:'项目补充说明.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer:Buffer.from('fixture only')});await page.waitForFunction(()=>document.querySelectorAll('.assistant-file-card').length===3);
 await page.locator('#assistantMessage').fill('帮我结合这份简历和图片里的岗位要求看看。');
 const form=page.locator('#assistantForm');assert(await page.locator('#assistantAttachment').evaluate(e=>e.getBoundingClientRect().bottom<=document.querySelector('#assistantMessage').getBoundingClientRect().top));
 await form.screenshot({path:path.join(out,'输入框-发送前.png')});
 await page.locator('#assistantSubmit').click();await page.waitForFunction(()=>!document.querySelector('#assistantStop').hidden);
 assert.equal(await page.locator('.assistant-file-card').count(),0);assert.equal(await page.locator('#assistantMessage').inputValue(),'');
 await page.waitForTimeout(60);assert.equal(calls.length,1);assert.match(calls[0].resume,/Playwright/);assert.match(calls[0].message,/Python \/ LangGraph/);
 const sent=page.locator('.assistant-message-user').first();assert.equal(await sent.locator('.assistant-sent-file').count(),3);assert.equal(await sent.locator('.assistant-sent-file img').count(),1);assert.doesNotMatch(await sent.locator('.assistant-message-text').textContent(),/附件：|\.pdf|OCR资料/);assert(await sent.locator('.assistant-sent-attachments').evaluate(e=>e.getBoundingClientRect().bottom<=e.parentElement.querySelector('.assistant-message-text').getBoundingClientRect().top));await sent.screenshot({path:path.join(out,'已发送附件-桌面.png')});
 const savedTurn={turnId:'t1',conversationId:id,session,assistant_flow_version:12,answer:'附件已读取。',result:{mode:'local'},trace:[]};history.push({message:calls[0].message,attachments:calls[0].attachments,attachment:'已读取简历',at:Date.now(),turn:savedTurn});
 await page.locator('#assistantMessage').fill('下一轮的新草稿');await form.screenshot({path:path.join(out,'输入框-发送后处理中.png')});
 json(pending.shift(),{turnId:'t1',conversationId:id,session,assistant_flow_version:12,answer:'隔离测试：附件已随本轮发送，输入框可以继续写下一条消息。',result:{mode:'local'},trace:[]});
 await page.waitForFunction(()=>document.querySelector('#assistantStop').hidden);assert.equal(await page.locator('#assistantMessage').inputValue(),'下一轮的新草稿');
 await page.locator('#assistantSubmit').click();await page.waitForTimeout(60);assert.equal(calls.length,2);assert.equal(calls[1].resume,undefined);assert.equal(calls[1].message,'下一轮的新草稿');
 json(pending.shift(),{error:'模拟发送失败'},500);await page.waitForFunction(()=>document.querySelector('#assistantStop').hidden);assert.equal(await page.locator('.assistant-file-card').count(),0);
 await page.locator('#assistantResumeFile').setInputFiles(doc);await page.locator('.assistant-file-card').waitFor();await page.locator('#assistantMessage').fill('失败后只在点击重试时恢复附件');await page.locator('#assistantSubmit').click();await page.waitForTimeout(60);json(pending.shift(),{error:'模拟失败'},500);await page.waitForFunction(()=>document.querySelector('#assistantStop').hidden);assert.equal(await page.locator('.assistant-file-card').count(),0);
 await page.locator('[data-message-action="retry"]').last().click();await page.locator('.assistant-file-card').waitFor();assert.match(await page.locator('#assistantMessage').inputValue(),/失败后/);
 await page.locator('#assistantSubmit').click();await page.waitForTimeout(60);await page.locator('#assistantStop').click();await page.waitForFunction(()=>document.querySelector('#assistantStop').hidden);assert.equal(await page.locator('.assistant-file-card').count(),0);pending.shift()?.destroy();
 await page.locator('#assistantResumeFile').setInputFiles(doc);await page.locator('.assistant-file-card').waitFor();await page.locator('#assistantResumeFile').setInputFiles(path.join(out,'ocr-验证样本.png'));await page.waitForFunction(()=>document.querySelectorAll('.assistant-file-card').length===2);
 await page.getByRole('button',{name:'移除附件：智能体开发实习简历.pdf',exact:true}).click();assert.equal(await page.locator('.assistant-file-card').count(),1);
 await page.locator('#assistantMessage').fill('解释图片里的文字');await page.setViewportSize({width:390,height:844});await form.screenshot({path:path.join(out,'输入框-手机宽度.png')});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await page.locator('#assistantSubmit').click();await page.waitForTimeout(60);assert.equal(calls.at(-1).resume,undefined);assert.match(calls.at(-1).message,/用户附图OCR资料/);json(pending.pop(),{turnId:'image',conversationId:id,session,assistant_flow_version:12,answer:'图片文字已传入本轮。',trace:[]});await page.waitForFunction(()=>document.querySelector('#assistantStop').hidden,{},{timeout:10000}).catch(async e=>{console.log(await page.locator('#assistantNotice').textContent(),errors,await page.locator('.assistant-message-assistant').last().textContent());throw e;});
 await page.reload();await page.locator('.assistant-sent-file').first().waitFor();assert.equal(await page.locator('.assistant-sent-file').count(),3);assert.equal(await page.locator('.assistant-sent-file img').count(),1);assert.doesNotMatch(await page.locator('.assistant-message-user .assistant-message-text').textContent(),/OCR资料|Python \/ LangGraph/);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.locator('.assistant-message-user').screenshot({path:path.join(out,'已发送附件-手机与历史恢复.png')});
 assert.deepEqual(errors,[]);await fs.writeFile(path.join(out,'浏览器验证.json'),JSON.stringify({scope:'真实前端＋隔离HTTP数据，无真实任务/模型调用',checks:['附件位于文本区上方','文档和图片卡片','发送时立即清空','处理期间可写下一轮草稿','完成后不覆盖草稿','后续请求不重复携带附件','失败后附件不自动残留','明确重试恢复附件','停止后不恢复已发送附件','独立移除文件','手机无横向溢出','图片作为参考文字而非强制简历','已发送PDF和DOCX独立卡片','图片缩略图位于文字上方','消息正文无附件占位文字','刷新恢复文件卡片与缩略图','历史正文不展示OCR附加资料','手机历史附件无横向溢出'],requests:calls.length,pageErrors:errors},null,2));console.log('18 browser checks passed');
}finally{for(const res of pending)res.destroy();await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
