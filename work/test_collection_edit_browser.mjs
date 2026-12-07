import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
const base='http://127.0.0.1:8789',out='E:/Codex/outputs/2026-11-27-M21卡片渲染修复';
await fs.mkdir(out,{recursive:true});
const mode=process.env.M21_BROWSER_MODE||'verify';
const original='61a90555-9d18-4836-b3fe-58e05d4fa202';
const browser=await chromium.launch({channel:'msedge',headless:true});
const errors=[],responses=[];
const page=await browser.newPage({viewport:{width:1440,height:1050},reducedMotion:'reduce'});
page.on('pageerror',e=>errors.push(e.stack));
page.on('response',async r=>{if(r.url().endsWith('/api/assistant/chat')){const body=await r.text();let turn;for(const line of body.split('\n'))if(line.startsWith('data: ')){const e=JSON.parse(line.slice(6));if(e.type==='done')turn=e.turn;}if(turn)responses.push(turn);}});
try{
 await page.goto(base+'/?view=assistant');
 await page.locator(`[data-session="${original}"]`).click();
 await page.waitForFunction(()=>!/正在恢复/.test(document.querySelector('#assistantNotice').textContent));
 const notice=await page.locator('#assistantNotice').textContent();
 if(mode==='reproduce'){
  assert.match(notice,/reading 'map'/);
  await page.screenshot({path:out+'/修复前-历史恢复失败.png'});
  await fs.writeFile(out+'/修复前.json',JSON.stringify({notice,errors},null,2));console.log('REPRODUCED: saved successful edit crashes real history renderer');
 }else{
  assert.doesNotMatch(notice,/恢复失败|reading 'map'/);
  const edited=page.locator('.assistant-message-assistant').last();
  assert.match(await edited.innerText(),/城市：深圳、广州/);
  assert.equal(await edited.locator('.assistant-collection-action').count(),1);
  await edited.screenshot({path:out+'/原失败会话-恢复成功.png'});
  if(mode==='live'){
   await page.locator('#assistantClear').click();
   for(const message of ['帮我爬取下数据科学家这一岗位数据呗','我只需要爬深圳还有广州的就行']){
    await page.locator('#assistantMessage').fill(message);await page.locator('#assistantSubmit').click();
    await page.waitForFunction(()=>document.querySelector('#assistantStop').hidden&&document.querySelectorAll('.assistant-message-assistant').length>0,null,{timeout:120000});
    assert.doesNotMatch(await page.locator('.assistant-message-assistant').last().innerText(),/本轮未完成|reading 'map'/);
   }
   assert.equal(responses.length,2);const [first,second]=responses;
   assert.deepEqual(second.result.action.config,{...first.result.action.config,cities:['深圳','广州'],city_scope:'selected'});
   const answer=page.locator('.assistant-message-assistant').last();
   assert.match(await answer.innerText(),/城市：深圳、广州/);
   assert.equal(await answer.locator('[data-decision="confirm"]:enabled').count(),1);
   assert.equal(await page.locator('.assistant-message-assistant').first().locator('[data-decision="confirm"]:enabled').count(),0);
   await answer.screenshot({path:out+'/原话实测-新版确认卡.png'});
   await page.reload();await page.waitForFunction(()=>document.querySelector('#assistantNotice').textContent.includes('已恢复历史'),null,{timeout:30000});
   assert.match(await page.locator('.assistant-message-assistant').last().innerText(),/城市：深圳、广州/);
   await page.screenshot({path:out+'/原话实测-刷新恢复.png'});
   await page.locator('.assistant-message-assistant').last().getByRole('button',{name:'取消',exact:true}).click();
   await page.waitForFunction(()=>!document.querySelector('#assistantMessages [data-decision="confirm"]:enabled'));
  }
  assert.deepEqual(errors,[]);
  await fs.writeFile(out+'/浏览器验收-'+mode+'.json',JSON.stringify({passed:true,mode,notice,errors,responses,scope:'真实8789页面；历史恢复只读；live仅创建/修改测试卡片，末尾取消，未确认采集'},null,2));
  console.log('PASS real browser history + '+mode);
 }
}catch(e){await page.screenshot({path:out+'/失败现场-'+mode+'.png'});await fs.writeFile(out+'/失败-'+mode+'.json',JSON.stringify({error:e.stack,notice:await page.locator('#assistantNotice').textContent(),errors,responses},null,2));throw e;}
finally{await browser.close();}
