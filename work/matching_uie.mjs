import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';
import {writeJsonAtomic} from './collector_storage.mjs';
import {matchHash} from './resume_matching_contract.mjs';

export const uieVersion='uie-source-spans-v3';
const root=path.resolve(import.meta.dirname,'..');
export function validateUieProfile(profile,text,{fields=null}={}){
  const output={};
  const allowed=['skills','tasks','education','experience','qualities','limitations','qualifications'];
  const selected=fields||['skills','tasks',...allowed.slice(2).filter(f=>profile?.[f]!==undefined)];
  if(!Array.isArray(selected)||!selected.length||new Set(selected).size!==selected.length||selected.some(f=>!allowed.includes(f)))throw Error('UIE画像字段配置无效');
  for(const field of selected){
    if(!Array.isArray(profile?.[field]))throw Error('UIE画像字段缺失');
    const unique=new Map();
    for(const item of profile[field]){
      if(!Number.isInteger(item.start)||!Number.isInteger(item.end)||item.start<0||item.end<=item.start||item.end>text.length||text.slice(item.start,item.end)!==item.text||!Number.isFinite(item.score)||item.score<0||item.score>1)throw Error('UIE原文位置校验失败');
      let lo=item.start,hi=item.end;
      while(lo>0&&!/[\n。；;!?！？]/.test(text[lo-1]))lo--;
      while(hi<text.length&&!/[\n。；;!?！？]/.test(text[hi]))hi++;
      unique.set(item.text,{...item,context:text.slice(lo,hi)});
    }
    output[field]=[...unique.values()];
  }
  return {...output,version:uieVersion};
}
export function createUieExtractor({directory,fields=null,modelDir=process.env.JOB_MATCHING_UIE_MODEL||'C:/Users/YS-Insight/Desktop/陈晓锋/爬虫系统/work/wordcloud_uie_models/uie-mini',python=process.env.JOB_MATCHING_UIE_PYTHON||path.join(root,'work/wordcloud_uie_env/Scripts/python.exe')}={}){
  let identity;
  async function signature(){
    if(!identity)identity=(async()=>{const hash=createHash('sha256');for(const file of ['config.json','vocab.txt','model.safetensors'])for await(const part of createReadStream(path.join(modelDir,file)))hash.update(part);try{hash.update(await fs.readFile(path.join(modelDir,'uie-domain.json')));}catch(e){if(e.code!=='ENOENT')throw e;}return uieVersion+':'+hash.digest('hex')+(fields?':'+fields.join(',')+':batch-v1':'');})().catch(e=>{identity=null;throw Error('本地UIE模型不可用，请配置 JOB_MATCHING_UIE_MODEL：'+e.code);});
    return identity;
  }
  async function extract(docs,{signal,onProgress=async()=>{},isolateFailures=false}={}){
    let domain;try{domain=JSON.parse(await fs.readFile(path.join(modelDir,'uie-domain.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    if(domain&&docs.some(d=>!(domain.kinds||[domain.kind]).includes(d.kind)))throw Error('该UIE领域模型仅验证过JD提取，不能用于个人简历');
    const validationFields=fields|| (domain?.prompts?Object.keys(domain.prompts):null);
    const progressMessage=validationFields?.length===1&&validationFields[0]==='qualifications'?'正在提取学历、在读与经验条件原文':'正在提取技能与职责原文';
    await fs.mkdir(path.join(directory,'uie'),{recursive:true});
    const version=await signature(),result={},failures=[],missing=[],keys=new Set();let reused=0;
    for(const doc of docs){
      if(keys.has(doc.key)||!['jd','resume'].includes(doc.kind)||typeof doc.text!=='string'||!doc.text.trim())throw Error('UIE输入无效或重复');keys.add(doc.key);
      const file=path.join(directory,'uie',matchHash(version+'\n'+doc.kind+'\n'+doc.text)+'.json');
      try{result[doc.key]=validateUieProfile(JSON.parse(await fs.readFile(file,'utf8')),doc.text,{fields:validationFields});reused++;}
      catch(e){if(e.code==='ENOENT')missing.push({...doc,file});else if(isolateFailures)failures.push({key:doc.key,error:'提取缓存校验失败：'+e.message});else throw e;}
    }
    await onProgress({stage:'uie',done:reused,total:docs.length,reused,message:progressMessage});
    if(missing.length){
      const temp=path.join(directory,'temp',randomUUID());await fs.mkdir(temp,{recursive:true});
      const input=path.join(temp,'input.json');await writeJsonAtomic(input,missing.map(({key,text,kind})=>({key,text,kind})));
      signal?.throwIfAborted();
      const child=spawn(python,['-B','-u',path.join(root,'work/matching_uie_worker.py'),'--model',modelDir,'--input',input,...(fields?['--fields',fields.join(',')]:[]),...(isolateFailures?['--isolate-errors']:[])],{windowsHide:true,env:{...process.env,TEMP:temp,TMP:temp,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore','pipe','pipe']});
      let buffer='',failure,queue=Promise.resolve(),received=new Set();const decoder=new StringDecoder('utf8');
      const abort=()=>child.kill();signal?.addEventListener('abort',abort,{once:true});
      child.stderr.resume();
      child.stdout.on('data',chunk=>{buffer+=decoder.write(chunk);let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);queue=queue.then(async()=>{
        if(failure)return;
        const row=JSON.parse(line),doc=missing.find(d=>d.key===row.key);if(!doc||received.has(row.key))throw Error('UIE返回重复或未知记录');
        try{if(row.error)throw Error(row.error);const value=validateUieProfile(row.profile,doc.text,{fields:validationFields});await writeJsonAtomic(doc.file,value);received.add(row.key);result[row.key]=value;}catch(error){if(!isolateFailures||error.code)throw error;failures.push({key:row.key,error:error.message});received.add(row.key);}
        await onProgress({stage:'uie',done:reused+received.size,total:docs.length,reused,message:progressMessage});
      }).catch(e=>{failure=e;child.kill();});}});
      try{const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});await queue;signal?.throwIfAborted();if(failure)throw failure;if(code!==0||received.size!==missing.length)throw Error('本地UIE提取未完成；已保存的提取结果可复用');}
      finally{signal?.removeEventListener('abort',abort);await fs.unlink(input).catch(()=>{});}
    }
    return {profiles:result,failures,identity:version,reused,extracted:missing.length};
  }
  return {extract,signature};
}
