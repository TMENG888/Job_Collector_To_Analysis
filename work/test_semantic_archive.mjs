import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createSemanticCloud,semanticScopeKey} from './insight-semantic-cloud.mjs';
import {importSemanticArchive} from './import-semantic-archive.mjs';
const root='E:/Codex/temp/20261125-semantic-archive';await fs.mkdir(root,{recursive:true});
const hash=b=>createHash('sha256').update(b).digest('hex');
const save=async(f,v)=>{await fs.mkdir(path.dirname(f),{recursive:true});await fs.writeFile(f,JSON.stringify(v));};
const cloud=directory=>createSemanticCloud('',{directory,credentials:{},supervised:{resolve:async(_input,role)=>({id:'model-'+role})}});
const row=(key,name)=>({key,fit:'include',skills:[],tasks:[{name,quote:name}]});
async function seed(dir,role,rows){
 const doc={role,inputFile:'kb://all',classifierId:'model-'+role,rows},file=path.join(dir,role+'.json');await save(file,doc);
 return {id:randomUUID(),role,inputFile:doc.inputFile,classifierId:doc.classifierId,file,sha256:hash(await fs.readFile(file))};
}
test('archive import verifies checksums, is idempotent and preserves other role evidence',async()=>{
 const dir=await fs.mkdtemp(root+'/import-'),source=dir+'/old',target=dir+'/new';
 const a=await seed(source,'智能体',[row('a','RAG搭建')]),b=await seed(target,'爬虫',[row('b','数据采集')]);
 await save(source+'/index.json',{'kb://all':a});await save(target+'/index.json',{'kb://all':b});
 const args={sourceDirectory:source,targetDirectory:target,roles:['智能体']};
 assert.equal((await importSemanticArchive(args)).imported.length,1);
 assert.equal((await cloud(target).profiles('智能体')).rows.length,0);
 assert.equal((await importSemanticArchive({...args,apply:true})).imported.length,1);
 assert.equal((await importSemanticArchive({...args,apply:true})).imported.length,0);
 assert.equal((await cloud(target).profiles('智能体')).rows[0].tasks[0].name,'RAG搭建');
 assert.equal((await cloud(target).profiles('爬虫')).rows[0].key,'b');
 await fs.writeFile(a.file,'{}');
 await assert.rejects(()=>importSemanticArchive({...args,apply:true}),/校验失败/);
 assert.equal((await cloud(target).profiles('智能体')).rows.length,1);
});
test('publishing two roles on the same library preserves both and reads legacy index',async()=>{
 const dir=await fs.mkdtemp(root+'/roles-'),legacy=await seed(dir,'智能体',[row('a','RAG搭建')]);
 await save(dir+'/index.json',{'kb://all':legacy});const service=cloud(dir);
 const publish=async(role,rows)=>service.importJoint({run:{id:randomUUID(),inputFile:'kb://all',role,jointAnnotations:true,status:'completed',requestedSamples:1},rows,sourceRows:1,scannedRows:1});
 await publish('爬虫',[row('b','数据采集')]);await publish('智能体',[row('c','工具调用')]);
 assert.equal((await service.profiles('智能体')).rows.length,2);
 assert.equal((await service.profiles('爬虫')).rows.length,1);
 assert.equal((await service.resolve('kb://all','爬虫',{id:'model-爬虫'})).role,'爬虫');
 assert.equal((await service.status('kb://all','爬虫')).run.role,'爬虫');
 assert.equal((await service.status('kb://all','智能体')).run.role,'智能体');
 assert.equal((await service.profiles('不存在')).rows.length,0);
 const index=JSON.parse(await fs.readFile(dir+'/index.json','utf8'));
 assert.ok(index[semanticScopeKey('kb://all','爬虫')]);assert.ok(index[semanticScopeKey('kb://all','智能体')]);
});
