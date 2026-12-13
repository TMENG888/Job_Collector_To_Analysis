import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {createProfilePreparation} from './profile_preparation.mjs';
import {createProfilePanel} from './profile_panel.mjs';
const output='E:/Codex/outputs/2026-12-09-统一需求规划',tmp='E:/Codex/temp/2026-12-09-semantic-browser/'+randomUUID();await fs.mkdir(output,{recursive:true});
const service=createProfilePreparation({directory:tmp,legacy:{list:async()=>[]},modelFactory:()=>{throw Error('no model needed')}});
const p=await service.library.create({name:'运维实习版 · 界面验收',role:'运维',profile:{summary:'具备 Linux 服务部署、容器和监控实践。',skills:[{name:'Linux',evidence:'使用 Linux 部署服务'},{name:'Docker',evidence:'使用 Docker 构建镜像'}],projects:[{name:'容器部署',responsibility:'部署和维护服务',evidence:'使用 Docker 构建镜像并部署服务'}],business_experience:[],query_facets:['Linux','Docker','部署','运维'],matching_query:'Linux Docker 服务部署'}});
const id=randomUUID(),record={id,title:'统一规划界面验收',created:Date.now(),updated:Date.now(),state:{workspace:{profileId:p.profile_id,profileVersion:p.version}},turns:[]};
const repository={read:async()=>record},panel=createProfilePanel({repository,matching:{profileCatalog:service.catalog,profileLibrary:service.library}});
const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));const meta=()=>({id,title:record.title,updated:record.updated,turn_count:record.turns.filter(r=>!r.turn.internal_subtask).length});
const json=(res,value)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));};
const server=http.createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://localhost'),u=url.pathname;
 if(u==='/api/assistant/context')return json(res,{knowledge:true,assistant_flow_version:12,model:{configured:false}});
 if(u==='/api/assistant/sessions')return json(res,{persistent:true,sessions:record.turns.length?[meta()]:[]});
 if(u==='/api/assistant/session')return json(res,{...meta(),turns:record.turns});
 if(u==='/api/assistant/workspace/profiles')return json(res,await panel.view({conversationId:id,profileId:url.searchParams.get('profileId')||undefined,version:url.searchParams.get('version')||undefined}));
 if(u==='/api/assistant/workspace')return json(res,{conversationId:id,actions:[],artifacts:[],capabilities:{taskControls:true}});
 if(u==='/api/assistant/continuation')return json(res,{managed:true,preparations:[],automaticTurns:[]});
 if(u==='/api/assistant/chat'){
  let text='';for await(const c of req)text+=c;const body=JSON.parse(text);
  const first={turnId:randomUUID(),conversationId:id,answer:'已保存这份简历的人才画像，可在右侧查看。',trace:[],result:{status:'ready',mode:'workspace',open:'profile',profile_view:{profile_id:p.profile_id,version:p.version,name:p.name},profile_id:p.profile_id}};
  const second={turnId:randomUUID(),conversationId:id,answer:'本轮画像已建立。当前尚无对应岗位数据，具体职位推荐仍待补齐数据后完成。',trace:[],result:{status:'partial',mode:'workspace'}};
  const turn={turnId:randomUUID(),conversationId:id,answer:first.answer+'\n\n'+second.answer,subturns:[{request:'建立画像',turn:first},{request:'推荐职位',turn:second}],trace:[],result:{status:'partial',mode:'multi_request'},usage:{input:120,output:80,estimate:0.001},session:meta()};
  record.turns=[{message:body.message,turn:{...first,internal_subtask:true,automatic:true}},{message:body.message,turn}];return json(res,turn);
 }
 if(u.startsWith('/api/'))return json(res,{});
 const file=path.resolve(root,'.'+(u==='/'?'/index.html':decodeURIComponent(u)));if(path.relative(root,file).startsWith('..'))throw Error('path');
 let content=await fs.readFile(file);if(file.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
 res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream')+'; charset=utf-8'});res.end(content);
 }catch(e){res.writeHead(500);res.end(e.message);}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);
 await page.locator('#assistantMessage').fill('基于本份简历建立画像，并推荐目标方向的职位');await page.locator('#assistantSubmit').click();
 await page.locator('.pp-identity h3').filter({hasText:p.name}).waitFor();
 assert.equal(await page.locator('.assistant-subanswer').count(),2);assert.equal(await page.locator('[data-operation-usage]').count(),0);
 assert(await page.locator('#assistantMessage').isVisible());assert(await page.locator('#careerResultPanel').isVisible());
 assert((await page.locator('#careerResultPanel').innerText()).includes('Docker'));
 await page.screenshot({path:path.join(output,'复合回答与画像侧栏.png')});
 await page.locator('#careerPanelClose').click();await page.reload();await page.locator('.assistant-subanswer').first().waitFor();
 assert.equal(await page.locator('.assistant-subanswer').count(),2);assert(await page.locator('#careerResultPanel').isHidden());
 await page.locator('[data-profile-view]').click();await page.locator('.pp-identity h3').filter({hasText:p.name}).waitFor();
 await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.deepEqual(errors,[]);await fs.writeFile(path.join(output,'浏览器验收.json'),JSON.stringify({passed:true,checks:['复合答案两项呈现','新画像自动打开','中间对话与输入框保留','历史不重复子任务','历史画像可重开','窄屏无横向溢出'],errors},null,2));console.log('PASS semantic result browser');
}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
