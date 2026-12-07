import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp='E:/Codex/temp/20261120-auto-processing';await fs.mkdir(temp,{recursive:true});
const data=await fs.mkdtemp(path.join(temp,'live-')),outputDir=path.join(data,'task');await fs.mkdir(outputDir);
await fs.writeFile(path.join(outputDir,'任务归属.json'),JSON.stringify({task_id:'automatic-fixture'}));
await fs.writeFile(path.join(data,'tasks.json'),JSON.stringify([{id:'automatic-fixture',label:'嵌入式开发',outputDir,datasetScopeVersion:2,status:'completed',platforms:[],cities:[]}]));
const native=new DatabaseSync(path.join(outputDir,'统一采集数据.sqlite'));
native.exec('CREATE TABLE metadata(task_id TEXT);CREATE TABLE jobs(platform TEXT,job_id TEXT,data TEXT,PRIMARY KEY(platform,job_id));');native.prepare('INSERT INTO metadata VALUES(?)').run('automatic-fixture');
const row={platform:'智联招聘',job_id:'embedded',job_name:'嵌入式软件开发工程师',company_name:'样本公司',city:'深圳市',salary:'200-300元/天',education:'本科',experience:'1-3年',employment_type:'实习',job_description:'岗位职责：负责嵌入式软件研发和固件开发，基于STM32进行C++驱动开发，进行RTOS实时任务调试与板级联调。维护设备驱动和串口协议，完成软硬件联合调试和故障排查。任职要求：熟悉Linux与ARM，掌握嵌入式系统的软件开发流程。'};
for(const value of [row,{...row,job_id:'invalid',job_description:'请先登录后查看岗位详情'}])native.prepare('INSERT INTO jobs VALUES(?,?,?)').run(value.platform,value.job_id,JSON.stringify(value));native.close();
const net=await import('node:net');const probe=net.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
const origin=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,[path.join(root,'job_collector_ui/server.mjs'),String(port)],{cwd:root,env:{...process.env,JOB_UI_DATA_DIR:data,JOB_UI_PORT:String(port),JOB_UI_START_WORKER:'0',JOB_UI_OPEN_BROWSER:'0',JOB_COMPUTE_BASE_URL:'',TEMP:temp,TMP:temp},stdio:['ignore','pipe','pipe'],windowsHide:true});
let log='';server.stdout.on('data',chunk=>log+=chunk);server.stderr.on('data',chunk=>log+=chunk);
async function request(route,body){const r=await fetch(origin+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});const data=await r.json();assert.ok(r.ok,JSON.stringify(data));return data;}
async function until(read,accept){for(let i=0;i<150;i++){if(server.exitCode!=null)throw Error(log);try{const value=await read();if(accept(value))return value;}catch(error){if(i===149)throw error;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Live check timed out: '+log.slice(-3000));}
try{
  // No browser or processing mutation request starts the cleaning operation.
  const processing=await until(()=>request('/api/knowledge/processing/status'),r=>!!r.published);
  assert.equal(processing.published.run.completed,2);assert.equal(processing.published.run.ready,1);
  const selection={inputFile:'kb://all',role:'嵌入式开发',analysisMode:'full'};
  await request('/api/insights/run',selection);
  const analysis=await until(()=>request('/api/insights'),r=>['completed','failed'].includes(r.status));
  assert.equal(analysis.status,'completed',analysis.error);assert.equal(analysis.report.total_rows,1);assert.equal(analysis.report.sample_rows,1);
  assert.equal(analysis.report.input_file,'kb://all');assert.equal(analysis.report.cohort_observations[0].salary_midpoint_k,5.4375);
  assert.equal(analysis.report.cohort_observations[0].province,'广东');assert.ok(analysis.report.analysis_snapshot.contextKey);
  const again=await request('/api/insights/run',selection);assert.equal(again.reused,true);
  console.log(JSON.stringify({passed:true,automaticRows:2,insightRows:1,invalidBodyExcluded:true,normalizedSalary:5.4375,reportReused:true,paidRequests:0}));
}finally{server.kill('SIGTERM');await new Promise(resolve=>server.exitCode!==null?resolve():server.once('exit',resolve));}
