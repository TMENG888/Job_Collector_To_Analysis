import {createInsightSupervised} from './insight-supervised.mjs';
import {createInsightQueryStore} from './insight-query-store.mjs';
import {knowledgeDatabasePath} from './knowledge_storage.mjs';
const dataDir=process.argv[2];if(!dataDir)throw Error('请指定预览数据目录');
process.env.JOB_UI_DATA_DIR=dataDir;
const models=createInsightSupervised(dataDir),store=createInsightQueryStore({dataDir,database:knowledgeDatabasePath(dataDir),catalog:()=>models.catalog(),models:()=>models.assistantModels()});
console.log(JSON.stringify({database:store.filename,catalog:await models.catalog()}));
await store.refresh(process.argv[3]);
const timer=setInterval(()=>{const status=store.status();if(!status.running){clearInterval(timer);store.close();console.log(JSON.stringify(status));if(status.error)process.exitCode=1;}},1000);
