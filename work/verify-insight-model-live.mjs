// Explicit opt-in live provider acceptance. Secret stays in memory, never
// printed, persisted or copied to the preview configuration.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createAssistantCredentialStore} from './job_assistant_credentials.mjs';
import {recognizeAssistantIntent} from './job_assistant_intent_api.mjs';
import {createInsightSupervised} from './insight-supervised.mjs';
import {createInsightQueryStore} from './insight-query-store.mjs';
import {createInsightQueryAgent} from './insight-query-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {assistantSessionDirectory} from './job_assistant_storage.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
import {assistantUsage} from './model_usage.mjs';
const [credentialsFile,dataDir,output]=process.argv.slice(2);if(!credentialsFile||!dataDir||!output)throw Error('请指定已有模型配置、预览数据目录和验收目录');
const credentials=createAssistantCredentialStore(credentialsFile);if(!(await credentials.status()).configured)throw Error('指定模型配置不可用');
const env=await credentials.load();process.env.JOB_UI_DATA_DIR=dataDir;
const service=createInsightSupervised(dataDir),database=knowledgeDatabasePath(dataDir),store=createInsightQueryStore({dataDir,database,catalog:()=>service.catalog(),models:()=>service.assistantModels()}),repository=createAssistantSessionStore(await assistantSessionDirectory(dataDir));
try{
  const message='数据分析岗位在全国各省的分布如何？广东的薪资怎么样？主要涉及哪些业务，为什么会出现这个岗位？';
  const semantic=await recognizeAssistantIntent({message,env,timeoutMs:45000});
  console.log(JSON.stringify({recognition:semantic.plan,diagnostic:semantic.diagnostic,usage:assistantUsage({requests:[semantic.diagnostic]})}));
  await fs.writeFile(path.join(output,'live-model-recognition.json'),JSON.stringify({plan:semantic.plan,diagnostic:semantic.diagnostic,usage:assistantUsage({requests:[semantic.diagnostic]})},null,2));
  if(semantic.route!=='career'||!semantic.plan)throw Error('真实语义规划未生成数据查询计划：'+JSON.stringify(semantic.diagnostic));
  assert.ok(semantic.plan.queries.some(q=>q.metric==='distribution'&&q.group==='province'&&Object.keys(q.filters).length===0));
  assert.ok(semantic.plan.queries.some(q=>q.metric==='salary'&&q.filters.province?.includes('广东')));
  assert.ok(semantic.plan.background.length>=1);
  const agent=createInsightQueryAgent({repository,store,database,getModel:async()=>env}),turn=await agent.run({message},semantic);
  assert.equal(turn.result.status,'ready');assert.equal(turn.execution,'langgraph');assert.ok(turn.blocks.some(b=>b.text?.includes('行业背景解释')));assert.equal(turn.usage.unknown,0);
  const record=await repository.read(turn.conversationId);record.title='图文问答 · DeepSeek实测';await repository.write(record);
  await fs.writeFile(path.join(output,'live-model-turn.json'),JSON.stringify(turn,null,2));
  console.log(JSON.stringify({conversationId:turn.conversationId,queryPlan:semantic.plan,statistics:turn.result.evidence.map(e=>({id:e.id,metric:e.metric,count:e.statistics.count,salary_count:e.statistics.salary_count})),usage:turn.usage}));
}finally{store.close();env.JOB_ASSISTANT_API_KEY='';}
