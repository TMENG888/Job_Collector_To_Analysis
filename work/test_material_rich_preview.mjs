import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createMaterialStore} from './assistant_materials.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';
process.env.LANGSMITH_TRACING='false';
const fixtures='E:/Codex/work/20261204-file-preview/fixtures',out='E:/Codex/outputs/2026-12-04-多格式预览';
const testDir=await fs.mkdtemp('E:/Codex/work/20261204-file-preview/run-'),store=createMaterialStore(path.join(testDir,'materials')),handler=createAssistantHandler({metadata:async()=>({})},null,{materialStore:store});
const publicRoot=path.resolve(import.meta.dirname,'../job_collector_ui/public');
const server=http.createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname.startsWith('/api/')){if(await handler(req,res,url.pathname))return;res.writeHead(404);res.end();return;}
 if(url.pathname==='/'){res.setHeader('content-type','text/html; charset=utf-8');res.end(`<!doctype html><style>:root{--paper:#fff;--ink:#26352f;--muted:#63736b;--teal:#28765b;--line:#dce5df;--soft:#f0f3f1}body{font:14px "Microsoft YaHei",sans-serif;margin:0;background:#f5f6f3}.assistant-chat-shell{padding:40px}button{font:inherit;border:1px solid #dce5df;background:white;border-radius:8px;padding:8px 12px}h1{font-size:25px}</style><main class="assistant-chat-shell"><h1>岗位助手</h1><p>查看与阅读上传资料</p><button id="anchor">模型设置</button><div id="links"></div></main><script type="module">import {installMaterialPanel,bindMaterialReferences} from '/assistant-materials.js';const request=async(url,body)=>{const r=await fetch(url,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});const data=await r.json();if(!r.ok)throw Error(data.error);return data;};installMaterialPanel({request,anchor:document.querySelector('#anchor')});const docs=(await request('/api/assistant/materials')).items;bindMaterialReferences(document.querySelector('#links'),docs);</script>`);return;}
 const file=path.resolve(publicRoot,'.'+decodeURIComponent(url.pathname));if(!file.startsWith(publicRoot+path.sep))throw Error('invalid path');const bytes=await fs.readFile(file);res.setHeader('content-type',({'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.wasm':'application/wasm'}[path.extname(file)]||'application/octet-stream'));res.end(bytes);
 }catch(e){if(!res.headersSent)res.writeHead(500);res.end(e.message);}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port,results=[],docs={};
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 for(const filename of ['排版示例.docx','排版示例.doc','岗位统计.xlsx','岗位统计.xls','汇报演示.pptx','汇报演示.ppt','交互示例.html','交互示例.htm',...(process.env.TEST_TEX==='1'?['示例.tex']:[])]){
  const bytes=await fs.readFile(path.join(fixtures,filename));const r=await fetch(base+'/api/assistant/attachment',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({filename,base64:bytes.toString('base64')})});const d=await r.json();assert.equal(r.status,200,JSON.stringify(d));docs[filename]=d.material;
 }
 // Use the user's real DOCX only in an isolated archive; never add fixtures to production.
 const production=createMaterialStore('E:/Codex/work/20261120-hadoop-preview/data/assistant_private/materials'),real=(await production.search()).items.find(d=>d.name==='报告.docx');
 if(real){const f=await production.file(real.id);docs[real.name]=await store.save({filename:f.name,base64:f.bytes.toString('base64')},{text:(await production.get(real.id)).text});}
 const page=await browser.newPage({viewport:{width:1500,height:1000}});page.setDefaultTimeout(120000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.locator('[data-material-id]').first().waitFor();
 const css=[...(await fs.readFile(path.join(publicRoot,'index.html'),'utf8')).matchAll(/<link rel="stylesheet"[^>]+href="([^"]+)"/g)].map(m=>m[1]);
 await page.evaluate(async urls=>{const anchor=document.head.firstChild;await Promise.all(urls.map(url=>new Promise(resolve=>{const l=document.createElement('link');l.rel='stylesheet';l.href=url;l.onload=resolve;l.onerror=resolve;document.head.insertBefore(l,anchor);})));document.body.classList.add('career-app');},css);
 async function open(name){await page.locator('#links [data-material-id="'+docs[name].id+'"]').click();}
 async function waitCanvas(){await page.locator('.material-page-paper canvas').first().waitFor();await page.waitForFunction(()=>!!document.querySelector('.material-page-paper .textLayer span'));}
 for(const name of ['排版示例.docx','排版示例.doc','汇报演示.pptx','汇报演示.ppt']){
  await open(name);await waitCanvas();assert.equal(await page.locator('.material-page').count(),name.startsWith('排版')?2:3);
  if(name.endsWith('pptx')){assert.equal(await page.locator('.material-slide-rail button').count(),3);await page.screenshot({path:out+'/PowerPoint幻灯片.png'});}
  if(name.endsWith('docx')){assert.equal(await page.locator('.material-file-path').count(),0);await page.screenshot({path:out+'/Word分页预览.png'});await page.getByLabel('预览缩放').selectOption('1.25');await waitCanvas();}
  results.push({format:path.extname(name),preview:'passed',pages:await page.locator('.material-page').count()});
 }
 for(const name of ['岗位统计.xlsx','岗位统计.xls']){
  await open(name);await page.locator('.material-sheet-grid').waitFor();assert.equal(await page.locator('.material-sheet-tabs button').count(),2);assert.equal(await page.locator('td[colspan="4"]').textContent(),'岗位数据 · 本次采集范围');assert.match(await page.locator('.material-sheet-grid').textContent(),/34.00%/);
  await page.getByRole('tab',{name:'明细',exact:true}).click();for(let i=0;i<4;i++){await page.locator('.material-sheet-scroll').evaluate(e=>{e.scrollTop=e.scrollHeight;});await page.waitForTimeout(100);}assert.equal(await page.locator('.material-sheet-grid tbody tr').count(),351);
  await page.getByRole('tab',{name:'岗位概览',exact:true}).click();await page.locator('td').filter({hasText:'18000'}).count();if(name.endsWith('xlsx'))await page.screenshot({path:out+'/Excel工作表.png'});
  await page.getByRole('button',{name:'打印排版',exact:true}).click();await waitCanvas();results.push({format:path.extname(name),grid:'passed',print:'passed',scrollRows:351});
 }
 for(const name of ['交互示例.html','交互示例.htm']){
  await open(name);const frame=page.frameLocator('.material-html-frame');await frame.getByRole('button',{name:'增加样本'}).click();assert.equal(await frame.locator('output').textContent(),'133');assert.equal(await page.locator('.material-html-frame').getAttribute('sandbox'),'allow-scripts');
  const f=await page.locator('.material-html-frame').elementHandle();assert.equal(await (await f.contentFrame()).evaluate(()=>{try{return !!parent.document.body;}catch{return false;}}),false);
  if(name.endsWith('html'))await page.screenshot({path:out+'/HTML交互预览.png'});results.push({format:path.extname(name),interaction:'passed',originIsolation:'passed'});
 }
 if(process.env.TEST_TEX==='1'){
  await open('示例.tex');await waitCanvas();await page.screenshot({path:out+'/LaTeX源码与PDF.png'});const before=(await store.file(docs['示例.tex'].id)).bytes;
  const editor=page.getByLabel('LaTeX 源码');await editor.fill((await editor.inputValue()).replace('岗位分析报告','修改后的报告'));await page.getByRole('button',{name:'编译预览',exact:true}).click();await page.getByText('编译完成',{exact:true}).waitFor();assert((await store.file(docs['示例.tex'].id)).bytes.equals(before));results.push({format:'.tex',compile:'passed',edit:'passed',originalPreserved:true});
 }
 if(real){await open(real.name);await waitCanvas();await page.screenshot({path:out+'/实际报告Word预览.png'});results.push({format:'real-docx',pages:await page.locator('.material-page').count()});}
 await page.setViewportSize({width:390,height:844});await page.waitForTimeout(300);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:out+'/手机文档预览.png'});
 await page.getByRole('button',{name:'关闭资料预览'}).focus();await page.keyboard.press('Escape');assert.equal(await page.locator('#assistantMaterialPanel').evaluate(e=>e.open),false);
 assert.deepEqual(errors,[]);results.push({mobile:'passed',keyboardClose:'passed',browserErrors:errors});
 const invalid=await fetch(base+'/api/assistant/material/preview/file?id='+docs['排版示例.docx'].id+'&revision=../../x&asset=pdf');assert.equal(invalid.status,400);
 const blocked=await fetch(base+'/api/assistant/material/preview?id='+docs['排版示例.docx'].id,{headers:{Origin:'https://example.com'}});assert.equal(blocked.status,403);
 results.push({invalidPath:'blocked',externalOrigin:'blocked'});
 await fs.writeFile(out+'/验收结果.json',JSON.stringify({results,testDir},null,2));console.log(JSON.stringify(results));
}finally{await browser.close();await new Promise(r=>server.close(r));}
