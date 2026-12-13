import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {createAssistantHandler} from './job_assistant_http.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
import {createProfilePreparation} from './profile_preparation.mjs';

const output='E:/Codex/outputs/2026-12-10-message-edit-layout',tmp='E:/Codex/temp/2026-12-10-message-edit-layout/'+randomUUID();
await fs.mkdir(output,{recursive:true});
const id=randomUUID(),materialId='a'.repeat(64),source='求职方向：系统维护\n使用 Linux 配置服务, 编写监控脚本';
const attachment={name:'resume.png',kind:'image',materialId};
let record={id,title:'图片简历编辑回归',created:1,updated:1,state:{},turns:[{at:1,message:'根据这份简历建立画像',attachments:[attachment],turn:{turnId:randomUUID(),conversationId:id,answer:'之前未完成',trace:[],result:{status:'failed'}}}]};
const metadata=r=>({id:r.id,title:r.title,updated:r.updated,turn_count:r.turns.length});
const repository={read:async key=>key===id?structuredClone(record):null,write:async r=>{record=structuredClone(r);},withLock:async(_id,fn)=>fn(),metadata};
let extractionCalls=0,materialReads=0,failNext=false;
const requests=[],modelInputs=[],errors=[];
const preparation=createProfilePreparation({directory:tmp,legacy:{list:async()=>[]},modelFactory:()=>({request:async(_p,input)=>{extractionCalls++;assert.equal(input.resume,source);return {summary:'系统维护实践',skills:[{name:'Linux',evidence:'使用 Linux 配置服务, 编写监控脚本'}],projects:[],business_experience:[],query_facets:['系统','维护','服务','监控'],matching_query:'系统维护'};},status:async()=>({usage:{requests:1,input:1,output:1,estimate:0}})})});
const matching={prepareProfile:preparation.prepare,profileCatalog:preparation.catalog,profileLibrary:preparation.library};
const agent=createMixedCareerAgent({repository,matching,store:{matchingCandidates:async()=>{throw Error('must not match');}},modelFactory:()=>({request:async()=>{throw Error('must not synthesize');},status:async()=>({usage:{}})})});
const handler=createAssistantHandler({}, {load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_MODEL:'deepseek-chat',JOB_ASSISTANT_API_KEY:'test-only'})}, {repository,intentRecognition:true,mixedAgent:agent,
 materialStore:{get:async key=>{assert.equal(key,materialId);materialReads++;return {id:materialId,name:attachment.name,text:source,format:'png'};},search:async()=>({items:[],total:0})},
 fetcher:async(_url,options)=>{modelInputs.push(JSON.parse(options.body));return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({type:'profile_library',action:'create',role:'系统维护',profile_input:{material_ids:[materialId],use_message:false}})},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}),{headers:{'content-type':'application/json'}});}});
const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const json=(res,v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(v));};
const server=http.createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://localhost'),u=url.pathname;
 if(u==='/api/assistant/context')return json(res,{knowledge:true,assistant_flow_version:12,message_editing:true,model:{configured:false}});
 if(u==='/api/assistant/sessions')return json(res,{persistent:true,sessions:[metadata(record)]});
 if(u==='/api/assistant/session')return json(res,{...metadata(record),turns:record.turns});
 if(u==='/api/assistant/workspace')return json(res,{conversationId:id,actions:[],artifacts:[],capabilities:{taskControls:true}});
 if(u==='/api/assistant/continuation')return json(res,{managed:true,preparations:[],automaticTurns:[]});
 if(u==='/api/assistant/chat'){
  if(failNext){failNext=false;for await(const _ of req){}return json(res,{error:'模拟网络故障'},500);}
  return await handler(req,res,u);
 }
 if(u.startsWith('/api/'))return json(res,{});
 const file=path.resolve(root,'.'+(u==='/'?'/index.html':decodeURIComponent(u)));if(path.relative(root,file).startsWith('..'))throw Error('path');
 let content=await fs.readFile(file);if(file.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
 res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream')+'; charset=utf-8'});res.end(content);
 }catch(e){json(res,{error:e.message},500);}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(new URL(r.url()).pathname==='/api/assistant/chat'&&r.method()==='POST')requests.push(r.postDataJSON());});
 await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);await page.locator(`[data-session="${id}"]`).click();
 await page.locator('#assistantNotice').filter({hasText:'已恢复历史'}).waitFor();
 const user=page.locator('.assistant-message-user').last();
 async function checkEditLayout(){
  assert(await page.locator('.assistant-message-assistant').last().isVisible(),'编辑期间保留历史回答');
  const box=await page.locator('.assistant-message-editor').boundingBox(),attachmentBox=await user.locator('[data-material-id]').first().boundingBox();
  assert(attachmentBox.y+attachmentBox.height<=box.y,'附件必须在编辑框外');
  assert.equal(await user.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
  assert.equal(await user.evaluate(el=>getComputedStyle(el).paddingTop),'0px');
 }
 await user.hover();await user.getByRole('button',{name:'编辑',exact:true}).click();await checkEditLayout();
 await page.screenshot({path:path.join(output,'编辑态-桌面.png')});
 await page.setViewportSize({width:390,height:844});await checkEditLayout();
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.screenshot({path:path.join(output,'编辑态-手机.png')});
 await page.locator('.assistant-message-editor').getByRole('button',{name:'取消',exact:true}).click();
 assert(await page.locator('.assistant-message-assistant').last().isVisible());
 assert.equal(requests.length,0,'取消编辑不发送请求');
 await page.setViewportSize({width:1440,height:1000});
 async function edit(text){
  const close=page.locator('#careerPanelClose');if(await close.isVisible())await close.click();
  await user.hover();
  await user.getByRole('button',{name:'编辑',exact:true}).click();
  await checkEditLayout();
  await page.getByRole('textbox',{name:'修改提问内容'}).fill(text);
  await page.locator('.assistant-message-editor').getByRole('button',{name:'发送',exact:true}).click();
 }
 for(const text of ['按这张图片创建求职画像','重新整理此资料的个人画像']){
  await edit(text);await page.locator('#assistantNotice').filter({hasText:'回答完成'}).waitFor();
  assert.equal(requests.at(-1).attachments[0].materialId,materialId);
  assert.equal(record.turns.at(-1).attachments[0].materialId,materialId);
  assert.equal(record.turns.at(-1).turn.result.profile_preparation.status,'ready');
  assert.equal(await user.locator('[data-material-id]').count(),1);
 }
 await page.reload();await page.locator('#assistantNotice').filter({hasText:'已恢复历史'}).waitFor();
 failNext=true;const callsBefore=extractionCalls;await edit('刷新后继续使用此简历');
 await page.locator('.assistant-message-edit-error').filter({hasText:'模拟网络故障'}).waitFor();assert.equal(extractionCalls,callsBefore);
 await checkEditLayout();
 assert.equal(await user.locator('[data-material-id]').count(),1);assert.equal(await page.getByRole('textbox',{name:'修改提问内容'}).inputValue(),'刷新后继续使用此简历');
 await page.locator('.assistant-message-editor').getByRole('button',{name:'发送',exact:true}).click();
 await page.locator('#assistantNotice').filter({hasText:'回答完成'}).waitFor();
 assert.equal(requests.length,4);assert(requests.every(r=>r.attachments[0].materialId===materialId));
 assert.equal(extractionCalls,3);assert.equal(materialReads,3);assert.equal(modelInputs.length,3);
 assert(modelInputs.every(r=>JSON.stringify(r.messages).includes('使用 Linux 配置服务')));
 const saved=await preparation.library.get(record.turns.at(-1).turn.result.profile_id);
 assert.equal(saved.profile.skills[0].name,'Linux');assert.equal(saved.sources[0].text,source);
 const close=page.locator('#careerPanelClose');if(await close.isVisible())await close.click();
 await page.screenshot({path:path.join(output,'编辑重发保留图片.png')});assert.deepEqual(errors,[]);
 await fs.writeFile(path.join(output,'浏览器验证.json'),JSON.stringify({passed:true,realHTTP:true,realGraph:true,model:'stub',edits:3,failedRequest:1,materialReads,extractionCalls,attachmentUploads:0,errors},null,2));
 console.log('PASS: repeated edit, reload, failed-send retry retain attachment IDs; real HTTP/graph create profiles from archived OCR');
}catch(error){const page=browser.contexts()[0]?.pages()[0];if(page){await fs.writeFile(path.join(output,'失败页面.txt'),await page.locator('body').innerText());await page.screenshot({path:path.join(output,'失败页面.png')});}throw error;}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
