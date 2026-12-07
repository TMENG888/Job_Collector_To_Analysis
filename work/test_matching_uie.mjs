import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createUieExtractor,validateUieProfile} from './matching_uie.mjs';
const root='E:/Codex/temp/20261127-uie-domain-training/tests';await fs.mkdir(root,{recursive:true});
test('UIE consumers validate UTF16 source spans, not reconstructed labels',()=>{
 const text='🚀熟悉Python。';const p=validateUieProfile({skills:[{text:'熟悉Python',start:2,end:10,score:.8}],tasks:[]},text);assert.equal(p.skills[0].text,'熟悉Python');
 assert.throws(()=>validateUieProfile({skills:[{text:'精通Python',start:2,end:10,score:.8}],tasks:[]},text),/原文/);
});
test('domain threshold and schema metadata invalidate extraction cache identity',async()=>{
 const modelDir=await fs.mkdtemp(path.join(root,'model-'));
 for(const file of ['config.json','vocab.txt','model.safetensors'])await fs.writeFile(path.join(modelDir,file),'test-only');
 const first=await createUieExtractor({directory:root,modelDir}).signature();
 await fs.writeFile(path.join(modelDir,'uie-domain.json'),JSON.stringify({kind:'jd',threshold:.5}));
 const second=await createUieExtractor({directory:root,modelDir}).signature();assert.notEqual(first,second);
 await fs.writeFile(path.join(modelDir,'uie-domain.json'),JSON.stringify({kind:'jd',threshold:.7}));
 assert.notEqual(second,await createUieExtractor({directory:root,modelDir}).signature());
});
test('JD-only checkpoints cannot silently process a personal resume',async()=>{
 const modelDir=await fs.mkdtemp(path.join(root,'kind-'));await fs.writeFile(path.join(modelDir,'uie-domain.json'),JSON.stringify({kind:'jd',threshold:.5}));
 await assert.rejects(()=>createUieExtractor({directory:root,modelDir}).extract([{key:'cv',kind:'resume',text:'使用Python'}]),/个人简历/);
});
test('qualification-only models preserve exact clauses and UTF16 offsets',()=>{
 const text='🚀本科以上，3年经验，优秀应届生可放宽。';
 const quote='本科以上，3年经验，优秀应届生可放宽';
 const p=validateUieProfile({qualifications:[{text:quote,start:2,end:2+quote.length,score:.9}]},text,{fields:['qualifications']});
 assert.equal(p.qualifications[0].text,quote);
 assert.equal(p.skills,undefined);
 assert.throws(()=>validateUieProfile({qualifications:[]},text),/缺失/);
 assert.throws(()=>validateUieProfile({skills:[],tasks:[]},text,{fields:['qualifications']}),/缺失/);
 for(const fields of [[],['qualifications','qualifications'],['unknown']])assert.throws(()=>validateUieProfile({},text,{fields}),/配置/);
});
test('explicit field selection is part of UIE cache identity',async()=>{
 const modelDir=await fs.mkdtemp(path.join(root,'fields-'));
 for(const file of ['config.json','vocab.txt','model.safetensors'])await fs.writeFile(path.join(modelDir,file),'test-only');
 const q=await createUieExtractor({directory:root,modelDir,fields:['qualifications']}).signature();
 const s=await createUieExtractor({directory:root,modelDir,fields:['skills','tasks']}).signature();
 assert.notEqual(q,s);
});
