import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {loadSemanticCloud,semanticScopeKey} from './insight-semantic-cloud.mjs';
import {writeJsonAtomic} from './collector_storage.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=async file=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}};

// Import evidence only. Classification decisions, snapshots and matching completeness
// are still checked by the consuming service; a historical label is not a new decision.
export async function importSemanticArchive({sourceDirectory,targetDirectory,roles,apply=false}){
  if(!Array.isArray(roles)||!roles.length)throw Error('必须明确指定允许接入的岗位');
  if(path.resolve(sourceDirectory)===path.resolve(targetDirectory))throw Error('来源与目标目录不能相同');
  const sourceIndex=path.join(sourceDirectory,'index.json'),indexFile=path.join(targetDirectory,'index.json');
  const source=await read(sourceIndex),prepared=[],seen=new Set();
  for(const spec of Object.values(source)){
    if(!roles.includes(spec.role)||spec.experimental)continue;
    const key=semanticScopeKey(spec.inputFile,spec.role);
    if(seen.has(key))continue;
    seen.add(key);
    const preferred=source[key]||spec;
    const doc=await loadSemanticCloud(preferred,{role:preferred.role,inputFile:preferred.inputFile,classifierId:preferred.classifierId});
    const {byKey,segments,...portable}=doc;
    portable.importProvenance={sourceIndex,sourceFile:preferred.file,sourceSha256:preferred.sha256,sourceClassifierId:preferred.classifierId};
    const bytes=JSON.stringify(portable,null,2),sha256=hash(bytes);
    const file=path.join(targetDirectory,'imports',sha256,'labels.json');
    prepared.push({key,bytes,spec:{...preferred,file,sha256},rows:doc.rows.length});
  }
  const result={apply,sourceDirectory,targetDirectory,roles,imported:[],skipped:[]};
  let lock;
  if(apply){
    await fs.mkdir(targetDirectory,{recursive:true});
    lock=await fs.open(path.join(targetDirectory,'run.lock'),'wx');
    await lock.writeFile(JSON.stringify({pid:process.pid,operation:'import-semantic-archive'}));
  }
  try{
    const index=await read(indexFile);
    for(const item of prepared){
      const existing=index[item.key]||(index[item.spec.inputFile]?.role===item.spec.role?index[item.spec.inputFile]:null);
      const summary={role:item.spec.role,inputFile:item.spec.inputFile,rows:item.rows,file:item.spec.file};
      if(existing){result.skipped.push({...summary,reason:'已存在该岗位范围，保留当前标签'});continue;}
      if(apply){await fs.mkdir(path.dirname(item.spec.file),{recursive:true});await fs.writeFile(item.spec.file,item.bytes,'utf8');}
      index[item.key]=item.spec;result.imported.push(summary);
    }
    if(apply&&result.imported.length){
      result.backup=path.join(targetDirectory,'imports','index-before-'+randomUUID()+'.json');
      await fs.copyFile(indexFile,result.backup).catch(e=>{if(e.code!=='ENOENT')throw e;});
      await writeJsonAtomic(indexFile,index);
    }
    return result;
  }finally{if(lock){await lock.close();await fs.unlink(path.join(targetDirectory,'run.lock'));}}
}
