import fs from 'node:fs/promises';
import path from 'node:path';
import {createTypedExtraction,typedPersonalProfile} from './matching_typed_extraction.mjs';
import {redactClassifierText} from './insight-classifier-input.mjs';
import {createUnifiedJdExtraction} from './matching_unified_jd.mjs';
import {createUieExtractor} from './matching_uie.mjs';
import {fullJobIndexConfig} from './matching_job_index.mjs';
import {createStoredJobUieExtractor} from './job_uie_store.mjs';
import {textcnnBackend,textcnnIdentity,createStoredTextcnnExtractor} from './job_textcnn.mjs';
import {matchVectorJobs} from './resume_vector_matching.mjs';

export function jobQualificationMetadata(job){
  return Object.fromEntries(['education','education_raw','experience','experience_raw','experience_group','employment_type','employment_tags'].filter(k=>job[k]!=null).map(k=>[k,job[k]]));
}

export async function matchEvidenceJobs({jobs,resume,model,embeddings,directory,dataDir,uieModelDir,signal,budget,onProgress=async()=>{},perChannel,candidateProfiles,candidateLimit=12}){
  if(!Number.isInteger(candidateLimit)||candidateLimit<1||candidateLimit>100)throw Error('精处理候选数量无效');
  if(!uieModelDir&&dataDir){
    try{const config=JSON.parse(await fs.readFile(path.join(dataDir,'matching-extraction.json'),'utf8'));if(config.version!=='matching-typed-spans-v1'||typeof config.modelDir!=='string')throw Error('UIE配置无效');uieModelDir=config.modelDir;}
    catch(e){if(e.code!=='ENOENT')throw e;}
  }
  jobs=jobs.map(j=>({...j,description:redactClassifierText(j.description).replace(/(?<!\d)\d{17}[\dXx](?!\w)/g,'[证件号已隐藏]')}));
  const uie=uieModelDir?createUieExtractor({directory,modelDir:uieModelDir}):null;
  const jdConfig=dataDir?await fullJobIndexConfig(dataDir):null;
  const jdUie=jdConfig?.backend===textcnnBackend?createStoredTextcnnExtractor({database:jdConfig.profileDatabase,identity:await textcnnIdentity(jdConfig.modelDir)}):jdConfig?.backend==='job-uie-store-v1'?createStoredJobUieExtractor({database:jdConfig.profileDatabase,identity:await createUieExtractor({directory,modelDir:jdConfig.modelDir,fields:['skills','tasks']}).signature()}):uie;
  const extractor=createTypedExtraction({directory:path.join(directory,'typed'),model,uie});
  const sources=await extractor.extract([{key:'__current_resume__',text:resume,kind:'resume'}],{signal,budget,onProgress});
  const profile=typedPersonalProfile(sources.__current_resume__);
  let retrieval,selected=jobs;
  if(candidateProfiles){
    await onProgress({stage:'candidate-retrieval',message:'正在使用已有岗位标签召回候选',total:jobs.length});
    retrieval=await matchVectorJobs({jobs,profile,semanticProfiles:candidateProfiles,embeddings,signal,onProgress,perChannel});
    selected=retrieval.ranked.slice(0,candidateLimit);
    await onProgress({stage:'candidate-extraction',message:'正在精处理召回候选',done:0,total:selected.length});
  }
  const extractionFailures=[];
  const jdExtractor=createUnifiedJdExtraction({directory:path.join(directory,'unified-jd'),model,uie:jdUie});
  Object.assign(sources,await jdExtractor.extract(selected.map(j=>({key:j.key,text:j.description,title:j.job_name,metadata:jobQualificationMetadata(j),kind:'jd'})),{signal,budget,onProgress,isolateFailures:true,onFailure:failure=>{extractionFailures.push(failure);return onProgress({stage:'candidate-skipped',message:'一条岗位提取未通过，继续核验其他候选',failed:extractionFailures.length});}}));
  selected=selected.filter(j=>sources[j.key]);
  if(!selected.length)throw Error('本轮候选均未完成证据提取，尚不能确认适配；失败记录已保留在提取追踪中');
  const semanticProfiles=Object.fromEntries(selected.map(j=>[j.key,{...sources[j.key],...(candidateProfiles?.[j.key]?.qualifications?{qualifications:candidateProfiles[j.key].qualifications}:{})}]));
  const result=await matchVectorJobs({jobs:selected,profile,semanticProfiles,embeddings,signal,onProgress,perChannel});
  result.ranked=result.ranked.map(j=>({...j,requirementExtraction:sources[j.key].requirementExtraction}));
  if(retrieval){
    result.performance={...result.performance,refined_channel_policy:result.performance.channel_policy,channel_policy:retrieval.performance.channel_policy,source_rows:jobs.length,indexed_rows:retrieval.performance.indexed_rows,unindexed_rows:retrieval.performance.unindexed_rows,refined_channel_rows:result.performance.channel_rows,channel_rows:retrieval.performance.channel_rows,refined_rows:selected.length,recall_candidate_rows:retrieval.ranked.length,refinement_limit:candidateLimit,recall_scope:'all-published-labeled-jobs'};
    for(const k of ['requests','input','output','estimate','unknown'])result.usage[k]=(result.usage[k]||0)+(retrieval.usage[k]||0);
    for(const k of ['encoded_texts','reused_texts'])result.performance[k]+=retrieval.performance[k];
  }
  result.performance.extraction_source=jdConfig?.backend===textcnnBackend?'textcnn-with-deepseek-unified-jd':jdUie?'uie-with-deepseek-unified-jd':'deepseek-unified-jd';
  result.performance.extraction_version=sources.__current_resume__.version;
  result.performance.extraction_failures=extractionFailures;
  result.performance.resume_fields=Object.fromEntries(['skills','tasks','education','experience','qualities','limitations'].map(f=>[f,sources.__current_resume__[f].length]));
  return {...result,typedProfile:sources.__current_resume__,typedSources:semanticProfiles};
}
