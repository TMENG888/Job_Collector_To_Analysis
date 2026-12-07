// Local acceptance on real, already materialized data. No provider requests.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createInsightSupervised} from './insight-supervised.mjs';
import {createInsightQueryStore} from './insight-query-store.mjs';
import {createInsightQueryAgent} from './insight-query-agent.mjs';
import {createAssistantSessionStore} from './job_assistant_sessions.mjs';
import {assistantSessionDirectory} from './job_assistant_storage.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
const [dataDir,output]=process.argv.slice(2);if(!dataDir||!output)throw Error('请指定预览数据目录和验收输出目录');
process.env.JOB_UI_DATA_DIR=dataDir;
const models=createInsightSupervised(dataDir),database=knowledgeDatabasePath(dataDir),store=createInsightQueryStore({dataDir,database,catalog:()=>models.catalog(),models:()=>models.assistantModels()}),repository=createAssistantSessionStore(await assistantSessionDirectory(dataDir));
const plan={role:'数据分析',followup:false,background:[],queries:[
  {id:'q1',question:'全国数据分析岗位主要分布在哪些省份？',metric:'distribution',group:'province',filters:{}},
  {id:'q2',question:'广东的数据分析岗位薪资怎么样？',metric:'salary',group:'province',filters:{province:['广东']}},
  {id:'q3',question:'哪些公司发布的数据分析岗位最多？',metric:'companies',group:'province',filters:{}},
]};
try{
  const readiness=await store.readiness(plan);if(readiness.status!=='ready')throw Error('真实岗位数据尚未准备好：'+JSON.stringify(readiness));
  const agent=createInsightQueryAgent({repository,store,database}),turn=await agent.run({message:'全国数据分析岗位分布如何？广东薪资怎么样？哪些公司发布最多？'},{route:'career',plan});
  const record=await repository.read(turn.conversationId);record.title='图文分析验收 · 真实岗位数据';await repository.write(record);
  await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'real-data-turn.json'),JSON.stringify(turn,null,2));
  console.log(JSON.stringify({conversationId:turn.conversationId,blocks:turn.blocks.map(b=>b.type),counts:turn.result.evidence.map(e=>({id:e.id,count:e.statistics.count,salary:e.statistics.salary_count,items:e.items.length})),usage:turn.usage}));
}finally{store.close();}
