import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {materialIdPattern} from './assistant_materials.mjs';

export const officeFormats=['doc','docx','xls','xlsx','ppt','pptx'];
export const extraFormats=[...officeFormats,'html','htm','tex'];
const root=process.env.JOB_MATERIAL_PREVIEW_CACHE||'E:/Codex/work/material-preview-cache';
const python=process.env.JOB_MATERIAL_PREVIEW_PYTHON||path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
const office=process.env.JOB_MATERIAL_OFFICE||'E:/Codex/runtime/libreoffice-preview/program/soffice.com';
const script=path.join(import.meta.dirname,'material_preview_parse.py');
const jobs=new Map();let queue=Promise.resolve();
export function runPreviewProcess(executable,args,{cwd,timeout=90000,env={},input,diagnostics=false}={}){
 return new Promise((resolve,reject)=>{
  const p=spawn(executable,args,{cwd,windowsHide:true,env:{...process.env,TEMP:root,TMP:root,...env},stdio:['pipe','pipe','pipe']});let output='',errors='',done=false;
  const finish=(error)=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve(output);};
  const timer=setTimeout(()=>{p.kill();finish(Error('预览处理超时，请缩小文件后重试'));},timeout);
  p.stdout.on('data',b=>{output+=b.toString();if(output.length>24*1024*1024){p.kill();finish(Error('预览内容过大'));}});p.stderr.on('data',b=>{if(errors.length<16000)errors+=b.toString();});
  p.on('error',()=>finish(Error('本机预览组件不可用，请检查预览运行环境')));p.on('close',c=>finish(c===0?null:Error(diagnostics?'LaTeX 编译未完成：'+errors.slice(-1800):'文件转换失败，请检查文件是否加密、损坏或缺少依赖')));p.stdin.on('error',()=>{});p.stdin.end(input);
 });
}
async function parse(mode,file){const output=await runPreviewProcess(python,['-I',script,mode,file]);const r=JSON.parse(output);if(r.error)throw Error(r.error);return r;}
export async function inspectOfficeUpload(bytes,format){
 if(['docx','xlsx','pptx'].includes(format)){
  await fs.mkdir(root,{recursive:true});const tmp=path.join(root,randomUUID()+'.'+format);
  try{await fs.writeFile(tmp,bytes);return await parse('inspect',tmp);}finally{await fs.unlink(tmp).catch(()=>{});}
 }
 if(!bytes.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex')))throw Error('Office 文件格式无效');
 return {text:'',extraction:'preview_pending'};
}
async function convertOffice(input,dir,format){
 // Keep the isolated Office profile short: Windows Office internals still hit MAX_PATH.
 const profile=path.join(root,'lo-'+randomUUID().slice(0,8));await fs.mkdir(path.join(profile,'user'),{recursive:true});
 await fs.writeFile(path.join(profile,'user/registrymodifications.xcu'),`<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item><item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item><item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item></oor:items>`);
 try{await runPreviewProcess(office,[`-env:UserInstallation=${pathToFileURL(profile).href}`,'--headless','--nologo','--nodefault','--nofirststartwizard','--norestore','--convert-to',format,'--outdir',dir,input],{cwd:dir});}
 finally{await fs.rm(profile,{recursive:true,force:true}).catch(()=>{});}
 const output=path.join(dir,path.basename(input,path.extname(input))+'.'+format.split(':')[0]);await fs.access(output);return output;
}
async function compileTex(dir){
 const name='material-tex-'+randomUUID();
 try{await runPreviewProcess('docker',['run','--rm','--name',name,'--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1','--pids-limit','64','--user','1000:1000','--tmpfs','/tmp:rw,noexec,nosuid,size=64m','--mount',`type=bind,source=${dir},target=/work`,'--mount',`type=bind,source=${process.env.JOB_MATERIAL_TEX_CACHE||'E:/Codex/work/material-tex-cache'},target=/cache,readonly`,'job-material-tex:1','--untrusted','--only-cached','--outdir','/work','/work/source.tex'],{cwd:dir,timeout:90000,diagnostics:true});}
 finally{await runPreviewProcess('docker',['rm','-f',name],{timeout:5000}).catch(()=>{});}
 await fs.rename(path.join(dir,'source.pdf'),path.join(dir,'preview.pdf'));
}
export function createMaterialPreview(store,{cacheRoot=root}={}){
 const folder=(id,revision)=>{if(!materialIdPattern.test(id||'')||!materialIdPattern.test(revision||''))throw Error('预览编号无效');return path.join(cacheRoot,id,revision);};
 const urls=(id,revision)=>({pdf_url:`/api/assistant/material/preview/file?id=${id}&revision=${revision}&asset=pdf`,sheet_url:`/api/assistant/material/preview/file?id=${id}&revision=${revision}&asset=sheet`});
 async function prepare(id,{source,revision,retry=false}={}){
  const d=await store.get(id);if(![...officeFormats,'tex'].includes(d.format))throw Error('该格式无需转换预览');
  if(source!==undefined&&(d.format!=='tex'||typeof source!=='string'||source.length>200000))throw Error('源码参数无效');
  if(source!==undefined)revision=createHash('sha256').update(source).digest('hex');
  revision=revision||id;const dir=folder(id,revision),key=dir;
  if(jobs.has(key)){if(jobs.get(key).status==='error'&&retry)jobs.delete(key);else return jobs.get(key);}
  const saved=await fs.readFile(path.join(dir,'ready.json'),'utf8').then(JSON.parse).catch(()=>null);if(saved?.cacheVersion===2){if(!d.text&&store.fillParsedText&&officeFormats.includes(d.format))await store.fillParsedText(id,(await parse('pdf',path.join(dir,'preview.pdf'))).text);return saved;}
  if(revision!==id&&source===undefined){const text=await fs.readFile(path.join(dir,'source.tex'),'utf8').catch(()=>null);if(text===null)throw Error('预览版本不存在');source=text;}
  if([...jobs.values()].filter(j=>j.status==='processing').length>=8)throw Error('预览队列繁忙，请稍后重试');
  if(jobs.size>128)for(const [k,v] of jobs){if(v.status!=='processing')jobs.delete(k);if(jobs.size<=64)break;}
  const state={status:'processing',cacheVersion:2,format:d.format,revision,...urls(id,revision)};jobs.set(key,state);
  queue=queue.catch(()=>{}).then(async()=>{
   try{
    await fs.mkdir(dir,{recursive:true});const f=await store.file(id),input=path.join(dir,'source.'+d.format);
    await fs.writeFile(input,source===undefined?f.bytes:source);
    if(d.format==='tex')await compileTex(dir);
    else{
     if(d.format.endsWith('x'))await parse('inspect',input);
     const pdf=await convertOffice(input,dir,'pdf');await fs.rename(pdf,path.join(dir,'preview.pdf'));
     if(!d.text&&store.fillParsedText){const parsed=await parse('pdf',path.join(dir,'preview.pdf'));await store.fillParsedText(id,parsed.text);}
     if(['xls','xlsx'].includes(d.format)){
      const normalized=path.join(dir,'normalized');await fs.mkdir(normalized,{recursive:true});
      const xlsx=await convertOffice(input,normalized,'xlsx');
      const grid=await parse('sheets',xlsx);await fs.writeFile(path.join(dir,'sheet.json'),JSON.stringify(grid));state.has_sheets=true;
     }
    }
    const signature=await fs.readFile(path.join(dir,'preview.pdf'));if(signature.subarray(0,5).toString()!=='%PDF-')throw Error('预览未生成有效 PDF');
    state.status='ready';await fs.writeFile(path.join(dir,'ready.json'),JSON.stringify(state));
   }catch(e){state.status='error';state.error=e.code==='ENOENT'?'未生成预览文件，请检查文档格式或本机预览组件':e.message;}
  });return state;
 }
 async function file(id,revision,asset){
  await store.get(id);const dir=folder(id,revision);if(!['pdf','sheet'].includes(asset))throw Error('预览资源无效');await fs.access(path.join(dir,'ready.json'));
  return {bytes:await fs.readFile(path.join(dir,asset==='pdf'?'preview.pdf':'sheet.json')),mime:asset==='pdf'?'application/pdf':'application/json; charset=utf-8'};
 }
 return {prepare,file};
}
