import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createMaterialStore} from './assistant_materials.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
process.env.LANGSMITH_TRACING='false';
process.env.JOB_ASSISTANT_PYTHON='E:/Codex/work/20261120-job-hadoop/work/wordcloud_uie_env/Scripts/python.exe';
const out='E:/Codex/outputs/2026-12-04-上传资料记忆',work='E:/Codex/work/20261204-material-memory';await fs.mkdir(out,{recursive:true});await fs.mkdir(work,{recursive:true});
const dir=await fs.mkdtemp(path.join(work,'browser-')),root=path.resolve(import.meta.dirname,'../job_collector_ui/public');
const store=createMaterialStore(path.join(dir,'materials')),repository=createAssistantSessionStore(path.join(dir,'sessions'),{protect:async(_,v)=>v});
const env={JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'fixture',JOB_ASSISTANT_API_KEY:'fixture'};
const creds={load:async()=>env,status:async()=>({configured:true,provider:'DeepSeek',provider_id:'deepseek',model:'fixture'})};
const handler=createAssistantHandler({metadata:async()=>({rows:0})},creds,{materialStore:store,repository,intentRecognition:true,
 fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify({type:'materials',operation:'search',query:''})},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:20}}),
 materialModelFactory:()=>({request:async(_,data)=>({answer:'这些是你已保存的资料，可打开查看。\n\n'+data.result.items.map(d=>'[[资料:'+d.id+']]').join('\n\n'),read_ids:[]}),status:async()=>({usage:{input:10,output:10,requests:1,estimate:0}})})});
const server=http.createServer(async(req,res)=>{try{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/api/assistant/workspace'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({actions:[],artifacts:[],running:false,capabilities:{}}));return;}
 if(u.pathname.startsWith('/api/')){if(await handler(req,res,u.pathname))return;res.writeHead(404);res.end();return;}
 const file=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));if(!file.startsWith(root+path.sep))throw Error('invalid path');
 let bytes=await fs.readFile(file);if(file.endsWith('index.html'))bytes=Buffer.from(bytes.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
 res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream')+'; charset=utf-8'});res.end(bytes);
 }catch(e){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:e.message}));}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({channel:'msedge',headless:true});const errors=[];
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',e=>errors.push(e.message));
 const fixture=await browser.newPage();await fixture.setContent('<h1>Resume fixture</h1><p>Python SQL Playwright</p>');const pdf=await fixture.pdf(),png=await fixture.screenshot();await fixture.close();
 const pdfDoc=await store.save({filename:'项目履历.pdf',base64:pdf.toString('base64')},{text:'Python SQL Playwright'});
 const image=await store.save({filename:'项目截图.png',base64:png.toString('base64')},{text:'项目截图识别正文'});
 const docxBytes=await fs.readFile(path.join(work,'项目说明.docx'));
 const docxResponse=await fetch(base+'/api/assistant/attachment',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({filename:'项目说明.docx',base64:docxBytes.toString('base64')})});assert.equal(docxResponse.status,200);const docx=(await docxResponse.json()).material;
 await page.goto(base);await page.locator('#assistantMessage').waitFor();
 await page.locator('#assistantResumeFile').setInputFiles({name:'能力说明.txt',mimeType:'text/plain',buffer:Buffer.from('熟悉 Python、SQL 与 Playwright。\n教育背景：本科。')});
 await page.locator('.assistant-file-card').waitFor();await page.locator('#assistantMessage').fill('列出我保存的资料');await page.locator('#assistantSubmit').click();
 await page.waitForFunction(()=>document.querySelectorAll('.assistant-message-assistant [data-material-id]').length===4).catch(async e=>{console.log(JSON.stringify({errors,notice:await page.locator('#assistantNotice').textContent(),messages:await page.locator('#assistantMessages').textContent()}));await page.screenshot({path:out+'/联调诊断.png'});throw e;});
 assert.equal(await page.locator('.assistant-message-assistant a .material-type-word').count(),1);assert.equal(await page.locator('.assistant-message-assistant a .material-type-pdf').count(),1);
 const link=page.locator('.assistant-message-assistant a[data-material-id]').filter({hasText:'能力说明.txt'});assert.match(await link.getAttribute('title'),/original\.txt$/);await link.click();
 await page.locator('.material-file-viewer pre').waitFor();assert.match(await page.locator('.material-file-viewer pre').textContent(),/Playwright/);
 assert.equal(await page.locator('.material-file-info').getAttribute('title'),await link.getAttribute('title'));await page.screenshot({path:out+'/资料链接与右侧预览.png'});
 const download=await page.locator('.material-file-info a').getAttribute('href');assert.match(await (await fetch(new URL(download,base))).text(),/Python/);
 await page.getByRole('button',{name:'关闭资料预览'}).click();await page.reload();
 await page.locator('.assistant-message-assistant a[data-material-id]').first().waitFor();assert.equal(await page.locator('.assistant-sent-file[data-material-id]').count(),1);
 await page.locator('.assistant-sent-file[data-material-id]').press('Enter');await page.locator('.material-file-viewer pre').waitFor();await page.getByRole('button',{name:'关闭资料预览'}).click();
 await page.locator('.assistant-material-library-open').click();await page.locator('.material-library-item').first().waitFor();assert.equal(await page.locator('.material-library-item').count(),4);
 assert.notEqual(await page.locator('.material-library-item .material-type-word').evaluate(e=>getComputedStyle(e).color),await page.locator('.material-library-item .material-type-pdf').evaluate(e=>getComputedStyle(e).color));
 await page.screenshot({path:out+'/文件类型卡片与资料库.png'});
 await page.locator(`.material-library-item[data-material-id="${docx.id}"]`).click();await page.getByRole('button',{name:'解析正文',exact:true}).click();await page.locator('.material-file-viewer pre').waitFor();assert.match(await page.locator('.material-file-viewer pre').textContent(),/断点恢复/);await page.locator('[data-material-back]').click();
 await page.locator(`.material-library-item[data-material-id="${pdfDoc.id}"]`).click();await page.locator('.material-file-viewer iframe').waitFor();assert.match(await page.locator('iframe').getAttribute('src'),new RegExp(pdfDoc.id));
 await page.getByRole('button',{name:'识别正文',exact:true}).click();assert.match(await page.locator('.material-file-viewer pre').textContent(),/Python/);
 await page.locator('[data-material-back]').click();await page.locator(`.material-library-item[data-material-id="${image.id}"]`).click();await page.locator('.material-file-viewer img').waitFor();
 assert.equal(await page.locator('.material-file-viewer img').evaluate(img=>img.complete&&img.naturalWidth>0),true);
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:out+'/手机资料预览.png'});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await page.getByRole('button',{name:'关闭资料预览'}).focus();await page.keyboard.press('Escape');assert.equal(await page.locator('#assistantMaterialPanel').evaluate(e=>e.open),false);
 for(let i=0;i<25;i++){const text='滚动样例 '+i;await store.save({filename:`滚动样例-${i}.txt`,base64:Buffer.from(text).toString('base64')},{text});}
 await page.locator('.assistant-material-library-open').click();await page.locator('.material-library-item').first().waitFor();
 for(let i=0;i<4&&(await page.locator('.material-library-item').count())<29;i++){
  const before=await page.locator('.material-library-item').count();await page.locator('.material-panel-body').evaluate(e=>{e.scrollTop=e.scrollHeight;});
  await page.waitForFunction(n=>document.querySelectorAll('.material-library-item').length>n,before);
 }
 assert.equal(await page.locator('.material-library-item').count(),29);assert.equal(await page.locator('.material-library-item').evaluateAll(rows=>new Set(rows.map(r=>r.dataset.materialId)).size),29);
 assert.equal(await page.getByRole('button',{name:/上一页|下一页/}).count(),0);
 assert.doesNotMatch(await page.locator('.material-panel-body').textContent(),/原文件与解析正文均已保存在本机|启用归档前/);
 await page.locator('.material-search input').fill('能力说明');await page.locator('.material-search button').click();await page.waitForFunction(()=>document.querySelectorAll('.material-library-item').length===1);
 assert.match(await page.locator('.material-library-item').textContent(),/能力说明/);
 assert.deepEqual(errors,[]);await fs.writeFile(out+'/浏览器验证.json',JSON.stringify({checks:['真实上传归档','回答链接与悬停路径','右侧正文预览','原文件下载','刷新恢复引用','用户附件键盘打开','资料库目录','PDF预览与正文切换','图片预览','手机无横向溢出','Escape关闭'],pageErrors:errors,isolated:true},null,2));console.log('11 browser checks passed');
}finally{await browser.close();await new Promise(r=>server.close(r));}
