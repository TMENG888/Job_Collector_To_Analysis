import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {semanticRowKey,semanticEvidence,validateExtraction,validateSemantic,concreteSemanticVersion} from './insight-semantic-contract.mjs';
import {semanticProfile,createSemanticProfileSource} from './job-semantic-profile.mjs';
import {buildSkillDictionary} from './matching-skill-dictionary.mjs';
import {matchKeywordJobs} from './resume_keyword_matching.mjs';
import {requirementCoverage} from '../job_collector_ui/public/resume-coverage.js';
import {labelFrequency} from '../job_collector_ui/public/insight-cohorts.js';
import {summarizeQuery} from './insight-query-store.mjs';
import {evidenceBlocks} from './insight-query-agent.mjs';
import {validateQueryPlan} from './insight-query-plan.mjs';

const role='爬虫/数据采集',raw={job_name:'爬虫工程师',job_description:'掌握Python；熟悉SQL；具备采集容量规划能力；具备商品实体对齐能力；负责采集商品价格用于价格监测',industry:'互联网'};
const job={key:'job:1',content_hash:'h1',job_name:raw.job_name,description:raw.job_description,industry:raw.industry,company:'样例公司'};
const options=semanticEvidence(raw),batch=[{id:'1',key:semanticRowKey(raw),options}];
const tag=(name,i,extra={})=>({name,evidence_id:'E'+i,optional:false,alternative_group:'',...extra});
function row(){return validateExtraction({jobs:[{id:'1',skills:[tag('Python',1),tag('SQL',2),tag('采集容量规划',3),tag('商品实体对齐',4)],tasks:[{name:'商品价格采集与监测',evidence_id:'E5'}],requirements_complete:true,unresolved_requirements:[]}]},batch).rows[0];}
const profile={skills:['Python','SQL'].map(name=>({name,evidence:'我用'+name+'实现项目'})),projects:[]};
const root='E:/Codex/temp/20261124-shared-jd';await fs.mkdir(root,{recursive:true});

test('shared labels recover engineering requirements outside the base dictionary: two of four is 50, not 100',async()=>{
 const p=semanticProfile(job,row()),semanticProfiles={[job.key]:p},dictionary=buildSkillDictionary(role,null,semanticProfiles);
 assert.equal(p.complete,true);assert.ok(dictionary.entries.some(e=>e.canonical==='采集容量规划'));
 const result=await matchKeywordJobs({jobs:[job],profile,dictionary,semanticProfiles});
 assert.equal(result.ranked[0].skill_percentage,50);assert.equal(requirementCoverage(result.coverage[job.key]).total,4);
 assert.equal(result.coverage[job.key].tasks[0].name,'商品价格采集与监测');
 const cloud=labelFrequency([{skills:p.skills.map(t=>t.name)}],'skills');
 assert.deepEqual(new Set(cloud.map(t=>t.name)),new Set(result.coverage[job.key].items.flatMap(r=>r.alternatives)));
});

test('keyword-only and legacy labels never masquerade as complete matching percentages',async()=>{
 const dictionary=buildSkillDictionary(role);
 const lexical=await matchKeywordJobs({jobs:[job],profile,dictionary});
 assert.equal(lexical.ranked[0].skill_percentage,null);assert.equal(requirementCoverage(lexical.coverage[job.key]).pending,true);
 const legacy={...row(),contractVersion:'qwen-semantic-concrete-v2'};
 assert.equal(semanticProfile(job,legacy).complete,false);
 assert.equal(semanticProfile({...job,description:job.description+'新增要求'},row()),null);
 assert.equal(semanticProfile(job,{...row(),skills:[{name:'伪造技能',quote:'没有出现在正文'}]}).complete,false);
});

test('unknown requirement evidence remains pending and malformed optional metadata is rejected',()=>{
 const payload={jobs:[{id:'1',skills:[tag('Python',1)],tasks:[],requirements_complete:true,unresolved_requirements:['E3']}]};
 const parsed=validateExtraction(payload,batch).rows[0];assert.equal(parsed.requirements_complete,false);
 payload.jobs[0].skills[0].optional='false';assert.throws(()=>validateExtraction(payload,batch),/加分/);
 const joint=validateSemantic({jobs:[{id:'1',fit:'include',evidence_id:'E1',skills:[tag('Java',1)],tasks:[],requirements_complete:true,unresolved_requirements:[]}]},batch);
 assert.equal(joint.dropped,1);assert.equal(joint.rows[0].requirements_complete,false);
});

test('explicit alternatives count once; optional skills do not inflate denominator',async()=>{
 const raw2={job_name:'研发',job_description:'掌握Python或Java；具备SQL能力；Docker优先'},opts=semanticEvidence(raw2);
 const r=validateExtraction({jobs:[{id:'1',skills:[tag('Python',1,{alternative_group:'choice1'}),tag('Java',1,{alternative_group:'choice1'}),tag('SQL',2),tag('Docker',3,{optional:true})],tasks:[],requirements_complete:true,unresolved_requirements:[]}]},[{id:'1',key:semanticRowKey(raw2),options:opts}]).rows[0];
 const j={key:'a',...raw2,description:raw2.job_description},p=semanticProfile(j,r);
 const result=await matchKeywordJobs({jobs:[j],profile,dictionary:buildSkillDictionary('研发'),semanticProfiles:{a:p}});
 const c=requirementCoverage(result.coverage.a);assert.equal(c.total,2);assert.equal(c.optional,1);assert.equal(c.percentage,100);
});

test('resume edits reuse JD extraction; a new label version invalidates it',async()=>{
 const cacheFile=path.join(await fs.mkdtemp(root+'/cache-'),'index.json'),p=semanticProfile(job,row()),dictionary=buildSkillDictionary(role,null,{a:p});
 const run=(profile,shared=p)=>matchKeywordJobs({jobs:[job],profile,dictionary,semanticProfiles:{[job.key]:shared},cacheFile});
 assert.equal((await run(profile)).performance.extracted_skill_jobs,1);
 assert.equal((await run({...profile,skills:[]})).performance.reused_skill_jobs,1);
 assert.equal((await run(profile,{...p,hash:'changed'})).performance.extracted_skill_jobs,1);
});

test('source checks job content and role, while frozen source labels stay unchanged',async()=>{
 const dir=await fs.mkdtemp(root+'/source-'),database=path.join(dir,'jobs.sqlite'),db=new DatabaseSync(database);
 db.exec('CREATE TABLE jobs(job_key TEXT,content_hash TEXT,raw TEXT)');db.prepare('INSERT INTO jobs VALUES(?,?,?)').run(job.key,'h1',JSON.stringify(raw));db.close();
 const doc={role,rows:[row()]},read=createSemanticProfileSource({database,cloud:{profiles:async()=>doc}});
 assert.equal((await read(role,[job]))[job.key].complete,true);
 assert.deepEqual(await read(role,[{...job,content_hash:'changed'}]),{});
 await assert.rejects(()=>read('其他岗位',[job]),/方向不一致/);
 assert.equal(doc.rows[0].contractVersion,concreteSemanticVersion);
});

test('consultation clouds derive short keywords from shared field evidence and show at most 30 terms',()=>{
 const p=semanticProfile(job,row()),rows=[{key:job.key,skills:p.skills.map(t=>t.name),tasks:p.tasks.map(t=>t.name),semantic_labeled:true,semantic_evidence:p}, {skills:[],tasks:[],semantic_labeled:false}],pub={role,id:'g1',version:'v1'};
 const query={id:'q1',role,question:'爬虫主要做什么',metric:'tasks',keyword_view:'wordcloud',group:'none',filters:{}};
 const result=summarizeQuery(rows,query,pub);
 assert.equal(result.statistics.count,2);assert.equal(result.statistics.tagged_count,1);assert.equal(result.items[0].count,1);assert.match(result.items[0].evidence[0].quote,/价格监测/);
 const chart=evidenceBlocks([result]).find(b=>b.type==='chart');assert.equal(chart.view,'wordcloud');assert.equal(chart.total,1);
 const many=summarizeQuery([{skills:Array.from({length:65},(_,i)=>'Library'+i),semantic_labeled:true}],{...query,metric:'skills'},pub);assert.equal(many.items.length,30);
 const plan=validateQueryPlan({version:2,role,followup:false,queries:[query],background:[]});assert.equal(plan.queries[0].metric,'tasks');
 assert.deepEqual(validateQueryPlan(plan),plan);
});
