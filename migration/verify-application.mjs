import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options: {
  project: {type: 'string'}, port: {type:'string',default:'8789'},
  models: {type: 'boolean'}, 'data-dir': {type:'string'}
}});
if (!values.project) throw Error('Supply --project with the restored project directory');
const project = path.resolve(values.project);
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
const load = name => import(pathToFileURL(path.join(project,'work',name)).href);
await load('consultation-answer.mjs');
await load('managed_browser.mjs');
await load('profile_panel.mjs');
const base = `http://127.0.0.1:${port}`;
for (const route of ['/api/backend/health','/api/state','/api/insights','/profile-panel.js']) {
  const response = await fetch(base + route, {redirect:'error',signal:AbortSignal.timeout(30000)});
  if (!response.ok) throw Error(`${route}: HTTP ${response.status}`);
  if (route.endsWith('health')) {
    const health = await response.json();
    if (health.status !== 'ready' || !health.worker?.worker) throw Error('Node worker is not ready');
  } else if (route.endsWith('.js')) {
    if (!(await response.text()).includes('profileDetailHtml')) throw Error('Profile panel asset was not served');
  } else await response.json();
  console.log(`${route} OK`);
}
if (values.models) {
  if (!values['data-dir']) throw Error('Supply the running service data directory with --data-dir');
  const {classifierCredentials,QWEN_ENDPOINT,QWEN_MODEL} = await load('insight-supervised.mjs');
  const {embeddingEndpoint,embeddingModel,validateEmbeddingResponse} = await load('matching_embeddings.mjs');
  const key = await classifierCredentials(path.resolve(values['data-dir'])).load();
  for (const [name,url,body] of [
    ['label',QWEN_ENDPOINT,{model:QWEN_MODEL,messages:[{role:'user',content:'判断下列样例是否属于后端开发，只返回JSON字段label，值为include或exclude：开发REST API和数据库查询。'}],enable_thinking:false,response_format:{type:'json_object'},max_tokens:48}],
    ['embedding',embeddingEndpoint,{model:embeddingModel,input:{texts:['开发接口服务']},parameters:{text_type:'document'}}]
  ]) {
    try {
      const response = await fetch(url,{method:'POST',redirect:'error',headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const reply = await response.json();
      const usage = reply.usage || {};
      const input = usage.prompt_tokens ?? usage.total_tokens, output = usage.completion_tokens ?? (name === 'embedding' ? 0 : null);
      const estimate = Number.isInteger(input) && Number.isInteger(output) ? ((name==='label' ? input*0.8+output*2.7 : input*0.125)/1e6).toFixed(7) : 'unknown';
      console.log(`${name} HTTP 200, input ${input ?? 'unknown'}, output ${output ?? 'unknown'}, estimated CNY ${estimate}`);
      if (name === 'embedding') validateEmbeddingResponse(reply,1);
      else if (JSON.parse(reply.choices[0].message.content).label !== 'include') throw Error('Unexpected label');
    } catch (error) {
      console.error(`${name} failed: ${error.message}`);process.exitCode=1;
    }
  }
}
