import fs from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createGunzip,createGzip} from 'node:zlib';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {normalizeJobFields,PROCESSING_HASH,PROCESSING_VERSION} from './job_processing_rules.mjs';

// Versioned rule adapter: reuse the production normalizer instead of maintaining
// a second, subtly different salary/education/province implementation in Python.
const batch=path.resolve(process.argv[2]||''),manifest=JSON.parse(await fs.readFile(path.join(batch,'manifest.json'),'utf8'));
const input=createInterface({input:createReadStream(path.join(batch,manifest.files.jobs.file)).pipe(createGunzip()),crlfDelay:Infinity});
const filename='rule-values.jsonl.gz',target=path.join(batch,filename);
if(await fs.stat(target).catch(()=>null))throw Error('规则输入已存在，不覆盖不可变批次');
const output=createWriteStream(target,{flags:'wx'}),gzip=createGzip({level:5});gzip.pipe(output);let count=0;
for await(const line of input){if(!line.trim())continue;const job=JSON.parse(line);if(createHash('sha256').update(job.raw).digest('hex')!==job.content_hash)throw Error('来源正文哈希不一致');
  const normalized=normalizeJobFields(JSON.parse(job.raw));
  if(!gzip.write(JSON.stringify({job_key:job.job_key,content_hash:job.content_hash,normalized_json:JSON.stringify(normalized),rules_hash:PROCESSING_HASH})+'\n'))await once(gzip,'drain');count++;
}
gzip.end();await once(output,'close');if(count!==manifest.files.jobs.rows)throw Error('规则适配条数与来源清单不符');
const hash=createHash('sha256');for await(const chunk of createReadStream(target))hash.update(chunk);
const rules={version:PROCESSING_VERSION,hash:PROCESSING_HASH,file:filename,rows:count,bytes:(await fs.stat(target)).size,sha256:hash.digest('hex')};
await fs.writeFile(path.join(batch,'rules.json'),JSON.stringify(rules));console.log(JSON.stringify(rules));
