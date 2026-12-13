import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {createProfilePreparation} from './profile_preparation.mjs';
import {profileEntities} from './profile_delta.mjs';
import {createMixedCareerAgent} from './mixed-career-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {createProfilePanel} from './profile_panel.mjs';
import {createAssistantHandler} from './job_assistant_http.mjs';

const root=fileURLToPath(new URL('../job_collector_ui/public/',import.meta.url));
const output='E:/Codex/outputs/2026-12-09-profile-chat-sidebar',dir=`E:/Codex/temp/20261209-profile-chat-sidebar/${randomUUID()}`;
await fs.mkdir(output,{recursive:true});
const raw={summary:'具备 Python 开发、数据管道和接口集成实践，希望寻找数据工程相关实习机会。',skills:[{name:'Python',evidence:'使用 Python 编写数据处理脚本'},{name:'Pandas',evidence:'通过 Pandas 清洗和校验数据'}],projects:[{name:'业务数据管道',responsibility:'实现接口取数、数据清洗和质量校验',evidence:'实现接口取数、数据清洗和质量校验'}],business_experience:[{name:'电商数据处理',evidence:'参与电商数据处理'}],query_facets:['Python','数据处理','接口','Pandas'],matching_query:'Python 数据处理',unknowns:['到岗时间待补充']};
let failEdit=false,failRead=false,delayRead=0;
raw.matching_policy={version:'profile-filter-choices-v1',combination:'any',fields:Object.fromEntries(['experience','employment_type','education'].map(key=>[key,{include:[],exclude:[],evidence:[],origin:'profile'}])),facts:{education:{label:'本科',evidence:[{text:'计算机专业本科在读'}]}}};
const preparation=createProfilePreparation({directory:dir,legacy:{list:async()=>[]},modelFactory:()=>({request:async(prompt,input)=>{
  if(input.profiles)return {kind:'matched',reference:input.reference,profile_ids:[input.proposed_profile_id]};
  if(prompt.includes('只看事实'))return {complete:true,consistent:true,preserved:true,issues:[]};
  const m=input.message,p=input.current_profile;
  return {changes:[m.includes('删除')?{op:'remove',entity:'skill',id:p.skills.find(s=>s.name==='SQL').id,parent_id:'',field:'',value:null,evidence:m}:m.includes('修改')?{op:'replace',entity:'skill',id:p.skills.find(s=>s.name==='SQL').id,parent_id:'',field:'qualification',value:'基础使用',evidence:m}:{op:'add',entity:'skill',id:'',parent_id:'',field:'',value:{name:'SQL'},evidence:m}]};
},status:async()=>({usage:{input:1,output:1,requests:1,estimate:0}})})});
const a=await preparation.library.create({name:'数据工程实习版',role:'数据工程',profile:profileEntities(raw,'a'),sources:[{kind:'document',name:'示例简历.pdf',text:'使用 Python 编写数据处理脚本'}]});
const b=await preparation.library.create({name:'后端开发版',role:'后端开发',profile:profileEntities({...raw,summary:'Java 后端开发实践',skills:[{name:'Java',evidence:'使用 Java 开发服务'}]},'b')});
const repository=createAssistantSessionStore(dir+'/sessions',{protect:async(_op,v)=>v}),id=randomUUID();
await repository.write({id,title:'画像侧栏交互验收',created:Date.now(),updated:Date.now(),state:{workspace:{profileId:a.profile_id,profileVersion:a.version,profileVersionMode:'current'}},turns:[]});
const matching={prepareProfile:preparation.prepare,profileCatalog:preparation.catalog,profileLibrary:preparation.library,commitProfileDraft:preparation.commitDraft};
const agent=createMixedCareerAgent({repository,matching,store:{},modelFactory:()=>({request:async()=>{throw Error('unexpected model');},status:async()=>({usage:{}})})});
const profilePanel=createProfilePanel({repository,matching});
const handler=createAssistantHandler({},null,{repository,mixedAgent:agent,workspace:{profilePanel}});
const json=(res,v,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(v));};
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  try{
    if(u.pathname==='/api/assistant/chat'){
      let text='';for await(const chunk of req)text+=chunk;
      const body=JSON.parse(text);
      const turn=await agent.run(body,{profile_library:{selection:{action:'read',profile_id:b.profile_id,reference:'后端开发版'},rematch:false,target_roles:[],filters:{}}});
      await fs.writeFile(path.join(output,'聊天读取响应.json'),JSON.stringify(turn,null,2));
      return json(res,turn);
    }
    if(u.pathname==='/api/assistant/workspace/profiles'||u.pathname==='/api/assistant/workspace/action'){
      if(failRead&&req.method==='GET')return json(res,{error:'模拟读取故障'},500);
      if(failEdit&&req.method==='POST')return json(res,{error:'模拟提交故障'},500);
      if(delayRead&&req.method==='GET')await new Promise(r=>setTimeout(r,delayRead));
      return await handler(req,res,u.pathname);
    }
    const record=await repository.read(id),meta=repository.metadata(record);
    if(u.pathname==='/api/assistant/sessions')return json(res,{persistent:true,sessions:[meta]});
    if(u.pathname==='/api/assistant/context')return json(res,{assistant_flow_version:12,knowledge:true,model:{configured:false}});
    if(u.pathname==='/api/assistant/workspace')return json(res,{conversationId:id,actions:record.state.workspace.actions||[],artifacts:[],capabilities:{taskControls:true}});
    if(u.pathname==='/api/assistant/continuation')return json(res,{managed:true,preparations:[],automaticTurns:[]});
    if(u.pathname==='/api/assistant/session')return json(res,{...meta,turns:record.turns,has_resume:false});
    if(u.pathname.startsWith('/api/'))return json(res,{error:'fixture has no '+u.pathname},404);
    const target=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':decodeURIComponent(u.pathname)));
    if(path.relative(root,target).startsWith('..'))return json(res,{error:'Forbidden'},403);
    let content=await fs.readFile(target);
    if(target.endsWith('index.html'))content=Buffer.from(content.toString().replace(/<script type="module" src="\/app\.js[^\"]*"><\/script>/,'<script type="module">import {loadJobAssistant} from "/job-assistant.js";document.querySelectorAll(".app-view").forEach(e=>e.classList.add("hidden"));document.querySelector("#assistantView").classList.remove("hidden");document.body.classList.add("assistant-chat-page");loadJobAssistant();</script>'));
    res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(target)]||'application/octet-stream')+'; charset=utf-8'});res.end(content);
  }catch(e){json(res,{error:e.message},500);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1536,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?view=assistant`);await page.locator(`[data-session="${id}"]`).click();
  await page.locator('#assistantNotice').filter({hasText:'已恢复历史'}).waitFor();
  const panel=page.locator('#careerResultPanel');
  await page.locator('#assistantMessage').fill('查看后端开发版画像');await page.locator('#assistantSubmit').click();
  await panel.locator('.pp-identity h3').filter({hasText:'后端开发版'}).waitFor();
  assert((await panel.innerText()).includes('Java'));assert((await panel.innerText()).includes('学历、资历与求职条件'));
  assert.equal((await repository.read(id)).state.workspace.profileId,a.profile_id);
  const turn=(await repository.read(id)).turns.at(-1).turn;assert.doesNotMatch(turn.answer,/Java/);assert.equal(turn.result.profile_view.version,b.version);
  assert((await panel.innerText()).includes('本科'));
  await page.screenshot({path:path.join(output,'聊天查看画像-自动展开.png')});
  await page.locator('#careerPanelClose').click();await page.locator('[data-profile-view]').click();
  await panel.locator('.pp-identity h3').filter({hasText:'后端开发版'}).waitFor();
  await page.locator('#careerPanelClose').click();await page.reload();await page.locator('[data-profile-view]').waitFor();assert(await panel.isHidden());
  await page.locator('[data-profile-view]').click();await panel.locator('.pp-identity h3').filter({hasText:'后端开发版'}).waitFor();

  // An old chat entry must retain its exact version after later profile edits.
  await preparation.library.commit({id:b.profile_id,baseVersion:b.version,profile:{...b.profile,summary:'新版能力概述'}});
  await page.locator('#careerPanelClose').click();await page.locator('[data-profile-view]').click();
  await panel.locator('.pp-state').filter({hasText:'历史版本'}).waitFor();
  assert(!(await panel.innerText()).includes('新版能力概述'));
  failRead=true;await panel.locator('[data-pp-refresh]').click();await panel.locator('[data-pp-status]').filter({hasText:'读取失败'}).waitFor();
  failRead=false;await panel.locator('[data-pp-refresh]').click();await panel.locator('[data-pp-status]').filter({hasText:'所选版本'}).waitFor();
  await page.setViewportSize({width:375,height:812});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:path.join(output,'聊天查看画像-手机.png')});
  await page.setViewportSize({width:1536,height:1000});
  await panel.locator('[data-pp-word="skills:0"]').click();assert((await panel.innerText()).includes('使用 Java 开发服务'));
  await page.screenshot({path:path.join(output,'聊天查看画像-历史版本.png')});
  assert.equal((await repository.read(id)).state.workspace.profileId,a.profile_id);
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(output,'浏览器验收.json'),JSON.stringify({passed:true,checks:['聊天读取自动打开指定画像','技能和学历事实展示','聊天不重复全文','查看不切换匹配身份','关闭后入口可见并重开','历史消息不自动弹出','历史入口固定版本','失败可重试','375px无横向溢出','原文依据可展开'],errors},null,2));
  console.log('PASS: chat profile sidebar, history version, retry and mobile integration (stub intent, real graph/HTTP)');
}catch(error){const page=browser.contexts()[0]?.pages()[0];if(page){await fs.writeFile(path.join(output,'失败页面.txt'),await page.locator('body').innerText());await page.screenshot({path:path.join(output,'失败页面.png')});}throw error;}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
