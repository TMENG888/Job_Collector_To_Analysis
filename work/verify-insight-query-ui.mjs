import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const [output,base='http://127.0.0.1:8789']=process.argv.slice(2);if(!output)throw Error('请指定验收输出目录');
const turn=JSON.parse(await fs.readFile(path.join(output,'real-data-turn.json'),'utf8'));
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE||'C:/Users/YS-Insight/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/?view=assistant',{waitUntil:'networkidle'});
  await page.locator(`[data-session="${turn.conversationId}"]`).click();
  await page.locator('.ai-inline-figure').first().waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.ai-inline-map path').length>=30);
  assert.equal(await page.locator('.ai-inline-figure').count(),3);assert.equal(await page.locator('.ai-inline-metrics dd').count(),3);
  assert.equal(await page.locator('.assistant-workspace.cw-panel-open').count(),0);
  const map=page.locator('.ai-inline-map path[aria-label^="广东"]');await map.focus();await page.locator('.ai-map-tooltip:not([hidden])').waitFor();
  assert.match(await page.locator('.ai-map-tooltip').innerText(),/中位数/);assert.match(await page.locator('.ai-map-tooltip').innerText(),/最常见学历/);
  await page.locator('.assistant-chat-stage').evaluate(el=>el.scrollTop=0);
  await page.screenshot({path:path.join(output,'图文回答-省份地图.png'),fullPage:true});
  await page.locator('.ai-inline-metrics').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,'图文回答-薪资与公司排行.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});await page.locator('.assistant-chat-stage').evaluate(el=>el.scrollTop=0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.screenshot({path:path.join(output,'图文回答-手机宽度.png'),fullPage:true});
  // Values remain available in labels and keyboard tooltips, without duplicate disclosures.
  assert.equal(await page.locator('.ai-inline-table,.ai-chart-basis').count(),0);
  assert.equal(await page.locator('.assistant-message:has(.ai-inline-figure) .assistant-run-summary').count(),0);
  let liveModel=false;
  try{const live=JSON.parse(await fs.readFile(path.join(output,'live-model-turn.json'),'utf8'));await page.setViewportSize({width:1440,height:1000});await page.locator(`[data-session="${live.conversationId}"]`).click();await page.waitForFunction(()=>document.querySelector('.assistant-inline-answer')?.textContent.includes('行业背景解释'));await page.waitForFunction(()=>document.querySelectorAll('.ai-inline-map path').length>=30);assert.equal(await page.locator('.ai-inline-figure').count(),2);assert.match(await page.locator('.assistant-message-text').last().innerText(),/行业背景解释/);await page.locator('.assistant-chat-stage').evaluate(el=>el.scrollTop=0);await page.screenshot({path:path.join(output,'DeepSeek真实图文问答.png'),fullPage:true});liveModel=true;}catch(error){if(error.code!=='ENOENT')throw error;}
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(output,'ui-verification.json'),JSON.stringify({conversationId:turn.conversationId,charts:3,mapRegions:await page.locator('.ai-inline-map path').count(),mobileWidth:390,horizontalOverflow:false,pageErrors:errors,liveModelHistoryRendered:liveModel},null,2));
  console.log('UI passed: inline map, salary, top10, keyboard tooltip, mobile, history; no redundant tables or evidence panels');
}finally{await browser.close();}
