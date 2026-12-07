import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {processingDirectory} from './job_processing_cache.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';

test('per-application storage selection fails closed on unavailable disks and preserves isolated defaults',async()=>{
  const parent='E:/Codex/temp/20261122-hadoop-bridge';await fs.mkdir(parent,{recursive:true});const root=await fs.mkdtemp(path.join(parent,'storage-'));
  try{
    const data=path.join(root,'data'),cache=path.join(root,'cache');await fs.mkdir(data);await fs.mkdir(cache);
    const fallback=processingDirectory(data);assert.notEqual(fallback,cache);
    await fs.writeFile(path.join(data,'processing-storage.json'),JSON.stringify({directory:cache}));assert.equal(processingDirectory(data),path.resolve(cache));
    await fs.writeFile(path.join(data,'processing-storage.json'),JSON.stringify({directory:path.join(root,'missing')}));assert.throws(()=>processingDirectory(data),/不会改用/);
    const database=path.join(root,'serving.sqlite');await fs.writeFile(database,'fixture');await fs.writeFile(path.join(data,'knowledge-storage.json'),JSON.stringify({database}));assert.equal(knowledgeDatabasePath(data),path.resolve(database));
    await fs.unlink(database);assert.throws(()=>knowledgeDatabasePath(data),/不会创建替代空库/);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
