import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {writeJsonAtomic} from './collector_storage.mjs';

export const imageExtensions=['.png','.jpg','.jpeg','.webp','.gif','.bmp','.tif','.tiff'];
export const maxImageBytes=10*1024*1024;
export function imageMime(bytes){
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
  if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'image/webp';
  if(/^GIF8[79]a$/.test(bytes.toString('ascii',0,6)))return 'image/gif';
  if(bytes.toString('ascii',0,2)==='BM')return 'image/bmp';
  if(['49492a00','4d4d002a'].includes(bytes.subarray(0,4).toString('hex')))return 'image/tiff';
  throw Error('图片内容无法识别，请使用PNG、JPEG、WebP、GIF、BMP或TIFF');
}
export function ocrPlainText(text){
  return text.replace(/<｜box｜>[\s\S]*?<｜\/box｜>/g,'').replace(/<｜(?:\/)?(?:ref|det)｜>/g,'').replace(/<\|box\|>[\s\S]*?<\|\/box\|>/g,'').replace(/<\|(?:\/)?ref\|>/g,'').trim();
}
export async function recognizeImage({filename,bytes},{credentials,usageDirectory,fetcher=fetch,timeoutMs=185000}={}){
  const mime=imageMime(bytes);
  if(!usageDirectory)throw Error('OCR用量存储未配置');
  const config=await credentials?.load();
  if(config?.JOB_ASSISTANT_PROVIDER!=='deepseek'||!config.JOB_ASSISTANT_API_KEY)throw Error('请先配置DeepSeek密钥，图片需要通过DeepSeek OCR识别');
  await fs.mkdir(usageDirectory,{recursive:true});
  const id=randomUUID(),file=path.join(usageDirectory,id+'.json');
  const entry={id,operation:'image_ocr',provider:'DeepSeek',createdAt:new Date().toISOString(),sha256:createHash('sha256').update(bytes).digest('hex'),status:'in_flight',pages:0,estimate:0,unknown:0,unit:'page',pricePerPage:.0015};
  await writeJsonAtomic(file,entry);
  let payload,received=false;
  try{
    const form=new FormData();form.set('purpose','text_recognition');form.set('file',new Blob([bytes],{type:mime}),filename);
    const response=await fetcher('https://api.deepseek.com/v1/tools/ocr',{method:'POST',redirect:'error',headers:{authorization:`Bearer ${config.JOB_ASSISTANT_API_KEY}`},body:form,signal:AbortSignal.timeout(timeoutMs)});
    payload=await response.json();
    if(!response.ok||payload.error){received=true;throw Error(`DeepSeek OCR识别失败（${payload.error?.code||response.status}），请检查文件或稍后手动重试`);}
    if(!Number.isSafeInteger(payload.page_count)||payload.page_count<1||!Array.isArray(payload.pages)||payload.pages.length!==payload.page_count)throw Error('OCR页数响应无效，费用待核实');
    Object.assign(entry,{pages:payload.page_count,estimate:payload.page_count*.0015,providerId:payload.id,tokenUsage:payload.usage,status:'completed'});received=true;
    const pages=[...payload.pages].sort((a,b)=>a.index-b.index);
    if(pages.some((p,i)=>p.index!==i||typeof p.text!=='string'||p.finish_reason!=='stop'))throw Error('OCR结果存在缺页或截断，本次费用已记录；请拆分或裁剪图片后重试');
    const text=pages.map(p=>ocrPlainText(p.text)).join('\n\n').trim();
    if(!text)throw Error('图片中未识别到文字，请换用清晰的文字图片');
    if(text.length>40000)throw Error('识别文字超过40000字，请拆分图片');
    await writeJsonAtomic(file,entry);
    return {filename,text,characters:text.length,format:mime.split('/')[1],kind:'image',extraction:'deepseek-ocr',pages:entry.pages,usage:{estimate:entry.estimate,pages:entry.pages,unit:'page',referenceTokens:payload.usage},receiptId:id};
  }catch(error){
    entry.status=received?(entry.pages?'rejected_output':'failed'):'unknown';entry.unknown=received?0:1;await writeJsonAtomic(file,entry);
    const failure=new Error(received?error.message:'OCR连接中断或超时，识别可能仍在进行，费用待核实；未自动重试');
    failure.usage={estimate:entry.estimate,pages:entry.pages,unknown:entry.unknown,unit:'page'};throw failure;
  }
}
