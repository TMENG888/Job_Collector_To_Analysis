import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {recognizeImage,ocrPlainText,imageMime} from './assistant_image_ocr.mjs';
import {extractResumeAttachment} from './job_assistant_resume.mjs';
const root='E:/Codex/temp/20261127-composer-ocr';
await fs.mkdir(root,{recursive:true});
const bytes=Buffer.from([137,80,78,71,13,10,26,10,0]);
const credentials={load:async()=>({JOB_ASSISTANT_PROVIDER:'deepseek',JOB_ASSISTANT_API_KEY:'test-only'})};
const payload={id:'ocr-test',page_count:1,pages:[{index:0,text:'<｜ref｜>Python与LangGraph<｜/ref｜><｜box｜>[[1,2,3,4]]<｜/box｜>',finish_reason:'stop'}],usage:{input_tokens:10,output_tokens:5}};
async function setup(fetcher){return {credentials,usageDirectory:await fs.mkdtemp(path.join(root,'usage-')),fetcher};}
async function receipt(options){const [file]=await fs.readdir(options.usageDirectory);return JSON.parse(await fs.readFile(path.join(options.usageDirectory,file),'utf8'));}
test('OCR sends only documented multipart fields and charges pages, not tokens',async()=>{
 const o=await setup(async(url,init)=>{assert.equal(url,'https://api.deepseek.com/v1/tools/ocr');assert.equal(init.headers['content-type'],undefined);assert.deepEqual([...init.body.keys()],['purpose','file']);assert.equal(init.body.get('purpose'),'text_recognition');assert.equal(init.body.get('file').name,'简历.png');return new Response('\n\n'+JSON.stringify(payload));});
 const v=await extractResumeAttachment({filename:'简历.png',base64:bytes.toString('base64')},o);
 assert.equal(v.text,'Python与LangGraph');assert.equal(v.kind,'image');assert.equal(v.usage.estimate,.0015);assert.equal((await receipt(o)).status,'completed');
});
test('200 response containing provider error is failure with no charged pages',async()=>{
 const o=await setup(async()=>new Response(JSON.stringify({error:{code:'gateway_timeout_error'}})));
 await assert.rejects(recognizeImage({filename:'a.png',bytes},o),/识别失败/);assert.equal((await receipt(o)).estimate,0);assert.equal((await receipt(o)).unknown,0);
});
test('truncated output is not silently passed to the assistant and usage is retained',async()=>{
 const o=await setup(async()=>new Response(JSON.stringify({...payload,pages:[{...payload.pages[0],finish_reason:'length'}]})));
 await assert.rejects(recognizeImage({filename:'a.png',bytes},o),/截断/);assert.equal((await receipt(o)).estimate,.0015);assert.equal((await receipt(o)).status,'rejected_output');
});
test('network failure is unknown with no automatic retry',async()=>{
 let calls=0;const o=await setup(async()=>{calls++;throw Error('disconnected');});await assert.rejects(recognizeImage({filename:'a.png',bytes},o),/未自动重试/);assert.equal(calls,1);assert.equal((await receipt(o)).unknown,1);
});
test('invalid page shape and duplicate indexes are rejected',async()=>{
 const o=await setup(async()=>new Response(JSON.stringify({...payload,page_count:2,pages:[payload.pages[0],payload.pages[0]]})));
 await assert.rejects(recognizeImage({filename:'a.png',bytes},o),/缺页/);assert.equal((await receipt(o)).pages,2);
});
test('fake image content is rejected before any upload; ordinary text remains local',async()=>{
 assert.throws(()=>imageMime(Buffer.from('fake')),/无法识别/);
 const v=await extractResumeAttachment({filename:'简历.txt',base64:Buffer.from('Python开发实习').toString('base64')});assert.equal(v.text,'Python开发实习');
});
test('OCR retains reading text but strips box coordinates',()=>{assert.equal(ocrPlainText(payload.pages[0].text),'Python与LangGraph');});
