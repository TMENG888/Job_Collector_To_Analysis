import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {clickJob51Next,job51SessionPage} from './website_session_api.mjs';
import {channelErrorDiagnostic} from './channel_collection_diagnostics.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {requestInteractionRetry} from './channel_interaction_retry.mjs';

test('explicit retry releases only interaction failures and preserves unrelated channels and challenges',async()=>{
 const dir=await fs.mkdtemp('E:/Codex/work/20261207-job51-pagination/retry-'),task={id:'fixture',platforms:['job51'],outputDir:dir},file=path.join(dir,'采集清单.json');
 const error={code:'collection_error',stopChannel:true,error:'locator.click: Timeout 5000ms exceeded. intercepts pointer events'};
 const initial={task_id:'fixture',platforms:{job51:{rows:120,errors:[error]},jobonline:{rows:90,errors:[]}}};
 await fs.writeFile(file,JSON.stringify(initial));assert.equal((await requestInteractionRetry(task,'job51')).resolved,1);
 const after=JSON.parse(await fs.readFile(file));assert.deepEqual(after.platforms.jobonline,initial.platforms.jobonline);assert.equal(after.platforms.job51.rows,120);assert.equal(after.platforms.job51.errors[0].resolution,'manual_retry_requested');
 assert.equal((await requestInteractionRetry(task,'job51')).resolved,0);
 initial.platforms.job51.errors.push({code:'verification_required',stopChannel:true});await fs.writeFile(file,JSON.stringify(initial));assert.equal((await requestInteractionRetry(task,'job51')).resolved,0);assert.deepEqual(JSON.parse(await fs.readFile(file)),initial);
 await assert.rejects(requestInteractionRetry({...task,id:'foreign'},'job51'),/归属/);
});

test('hover menu clears, sticky controls stay clear and next clicks exactly once',async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:900,height:600}});
  await page.setContent(`<style>body{margin:0}.search-bar-fixed{position:fixed;top:0;right:0;height:120px;width:250px;background:#eee;z-index:5}.custom-option{display:none;height:480px;background:#aaa}.search-bar-fixed:hover .custom-option{display:block}.btn-next{position:absolute;right:20px;top:750px}main{height:1100px}</style><div class="search-bar-fixed">学历要求<div class="custom-option">本科</div></div><main></main><button class="btn-next" onclick="window.clicks=(window.clicks||0)+1">下一页</button>`);
  await page.mouse.move(800,30);assert.equal(await page.locator('.custom-option').isVisible(),true);
  await clickJob51Next(page,{actionTimeoutMs:500});assert.equal(await page.evaluate(()=>window.clicks),1);assert.equal(await page.locator('.custom-option').isVisible(),false);
  await page.setContent('<button class="btn-next" onclick="window.blockedClicks=1">下一页</button><div style="position:fixed;inset:0;background:#ddd;z-index:10">普通遮挡</div>');
  await assert.rejects(clickJob51Next(page,{actionTimeoutMs:150}),{code:'page_interaction_blocked'});assert.equal(await page.evaluate(()=>window.blockedClicks),undefined);
  await page.setContent('<div class="captcha-dialog">请按住滑块，拖动到最右边</div><button class="btn-next" onclick="window.challengeClick=1">下一页</button>');
  await assert.rejects(clickJob51Next(page,{actionTimeoutMs:150}),{code:'verification_required'});assert.equal(await page.evaluate(()=>window.challengeClick),undefined);
 }finally{await browser.close();}
});
test('page interaction failure is distinct from actual response/network timeout',()=>{
 assert.equal(channelErrorDiagnostic([{code:'collection_error',error:'locator.click: Timeout 5000ms exceeded. subtree intercepts pointer events'}]).code,'page_interaction_blocked');
 assert.equal(channelErrorDiagnostic([{code:'page_interaction_blocked'}]).code,'page_interaction_blocked');
 assert.equal(channelErrorDiagnostic([{code:'response_timeout'}]).code,'response_timeout');
 assert.equal(channelErrorDiagnostic([{code:'ETIMEDOUT'}]).code,'network_timeout');
});
test('official session response still verifies requested page and removes listeners',async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const page=await browser.newPage();await page.route('https://we.51job.com/**',route=>route.fulfill({contentType:route.request().url().includes('/api/')?'application/json':'text/html',body:route.request().url().includes('/api/')?JSON.stringify({status:'1',resultbody:{job:{totalCount:160,items:[{jobId:'141',jobName:'AI产品经理'}]}}}):'<button class="btn-next" onclick="fetch(\'/api/job/search-pc?pageNum=8\')">下一页</button>'}));
  await page.goto('https://we.51job.com/fixture');await page.evaluate(()=>{document.body.__vue__={$options:{name:'PCSearch'},getSearch(){},isLoading:false};});
  const body=await job51SessionPage(page,8,{method:'next',timeoutMs:3000});assert.equal(body.resultbody.job.items[0].jobId,'141');assert.equal(page.listenerCount('response'),0);
 }finally{await browser.close();}
});
