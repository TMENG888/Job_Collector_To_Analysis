// Display-only derivatives of field evidence. Never used for admission or matching.
import {keywordEntities,keywordAliases} from './insight-keyword-vocabulary.js';
export const FIELD_KEYWORD_VERSION='textcnn-field-tfidf-textrank-v1';
const norm=s=>String(s).normalize('NFKC').toLowerCase().trim();
const segmenter=new Intl.Segmenter('zh-CN',{granularity:'word'});
const stop=new Set('负责 参与 协助 完成 进行 以及 包括 使用 通过 基于 相关 熟悉 掌握 精通 熟练 了解 理解 具备 能力 经验 要求 优先 工作 岗位 职责 公司 团队 良好 扎实 较强 独立 以上 以下 至少 一种 一门 之一 等等 等 或 和 与 及 的 对 将 为 在 中 有 能 并 是 本科 硕士 博士 学历 专业 沟通 学习 责任心 主流 常用 基本 基础 各种 各类 日常 持续 不断 及时 有效 熟练掌握 熟练使用 熟悉使用 优先考虑 任职要求 工作职责 岗位职责 the and or of to in for with a an is are be as on by using use familiar proficiency experience knowledge ability strong excellent skills skill'.split(' '));
stop.add('code');
const generic=new Set('业务 场景 开发 设计 维护 优化 管理 建设 实现 系统 平台 技术 工具 应用 服务 需求 模型 数据 工程 分析 处理 支持 目标 任务 方案 内容 产品 质量 效果 性能 方法 方向 框架 架构 原理 语言 实际 过程 方面 领域 项目 相关技术 相关工作 工程师 应用开发 技术开发 工作内容'.split(' '));
const noisy=/熟悉|掌握|精通|熟练|具备|优先|要求|经验|学历|本科|硕士|博士|沟通|团队|责任心|福利|薪资|公司|招聘|能够|至少|不限|之一|一种|相关|以上|以下|良好|扎实|较强|具有|一定|我们|你们|他们|等方面|等技术|实际|过程|解决|进行|完成/;
const action=/开发|设计|分析|清洗|采集|治理|建模|挖掘|评估|评测|测试|部署|运维|维护|优化|调优|运营|推广|销售|营销|策划|制作|创作|剪辑|编写|撰写|调研|监测|监控|交付|集成|标注|训练|管理|建设|研发|搭建|处理|跟进|拓展|规划|核算|审核|检查|统计|预测|咨询|沟通|服务|实施|编排|检索|调用|生成|对接|落地|迭代/;
const taskEnd=/(?:开发|设计|分析|清洗|采集|治理|建模|挖掘|评估|评测|测试|部署|运维|维护|优化|调优|运营|推广|销售|营销|策划|制作|创作|剪辑|编写|撰写|调研|监测|监控|交付|集成|标注|训练|管理|建设|研发|搭建|处理|跟进|拓展|规划|核算|审核|检查|统计|预测|咨询|服务|实施|编排|检索|调用|生成|对接|报告|报表|看板|文档|用例|计划|方案|体系|流程|策略)$/;
const nounEnd=/算法|框架|模型|数据库|语言|协议|网络|系统|平台|工程|架构|编程|学习|图谱|技术|计算|表达式|自动化|知识库|接口|报表|报告|看板|指标|体系|流程|标准|方案|策略|文档|工具|组件|引擎|渠道|客户|需求|市场|产品|脚本|爬虫|智能体|微调|分布式$/;
const aliases=new Map(keywordAliases.flatMap(([canonical,...variants])=>[canonical,...variants].map(x=>[norm(x),canonical])));
const entityNames=[...new Set([...keywordEntities,...keywordAliases.flat()])].sort((a,b)=>b.length-a.length);
const entityCanonical=new Map(entityNames.map(x=>[norm(x),x]));
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const entityPattern=new RegExp(entityNames.map(s=>`(?<![A-Za-z0-9_])${escape(s).replace(/ /g,'\\s+')}(?![A-Za-z0-9_+#])`).join('|'),'gi');
const canonical=s=>aliases.get(norm(s))||entityCanonical.get(norm(s))||(/[a-z]/i.test(s)?s.toUpperCase():s);
function valid(term,field){
 if(term.length<2||term.length>18||stop.has(norm(term))||generic.has(term)||noisy.test(term)||/^\d/.test(term))return false;
 if(/^[A-Za-z][A-Za-z0-9.+#/-]*$/.test(term))return field==='skills'&&!stop.has(norm(term));
 if(!/^[\p{L}\p{N}.+#/ -]+$/u.test(term)||term.length>10)return false;
 if(/提供|可落地|提升|确保|保障|推动/.test(term))return false;
 return field==='tasks'?term.length>=4&&action.test(term)&&taskEnd.test(term):term.length>=4&&(nounEnd.test(term)||taskEnd.test(term));
}
export function fieldCandidates(quote,field){
 const text=String(quote||''),found=[],occupied=[];
 const add=(raw,start,known=false)=>{let name=canonical(raw);if(field==='tasks'&&!valid(raw,field))return;if(!known&&!valid(raw,field))return;if(field==='tasks'&&!valid(name,field))name=raw;found.push({name,raw,start,end:start+raw.length,known});};
 for(const m of text.matchAll(entityPattern)){add(m[0],m.index,true);occupied.push([m.index,m.index+m[0].length]);}
 // Unknown English identifiers survive intact, including C++, C#, Node.js.
 for(const m of text.matchAll(/[A-Za-z][A-Za-z0-9]*(?:[.+#-][A-Za-z0-9]*)*/g))if(!occupied.some(([a,b])=>m.index<b&&m.index+m[0].length>a))add(m[0],m.index);
 const words=[...segmenter.segment(text)].filter(x=>x.isWordLike);
 for(let i=0;i<words.length;i++)for(let n=1;n<=3&&i+n<=words.length;n++){
  const part=words.slice(i,i+n),start=part[0].index,end=part.at(-1).index+part.at(-1).segment.length;
  if(part.some(p=>stop.has(norm(p.segment))||/^[\u4e00-\u9fff]$/.test(p.segment))||part.slice(1).some((p,j)=>!/^\s*$/.test(text.slice(part[j].index+part[j].segment.length,p.index))))continue;
  if(occupied.some(([a,b])=>start<b&&end>a))continue;
  add(text.slice(start,end),start);
 }
 // Drop subphrases at the same position, not unrelated occurrences elsewhere.
 return found.filter((t,i)=>!found.some((o,j)=>j!==i&&o.start<=t.start&&o.end>=t.end&&(o.end-o.start>t.end-t.start||j<i))).sort((a,b)=>a.start-b.start);
}
function fragments(row,field){
 const evidence=row.semantic_evidence?.[field];
 if(evidence)return evidence.map(t=>({quote:t.quote||t.text||t.name||''}));
 return (row[field]||[]).map(t=>typeof t==='string'?{quote:row.evidence?.find(e=>e.label===t)?.quote||t}:{quote:t.quote||t.text||t.name||''});
}
export function buildFieldKeywordCloud(rows,field,{limit=30,includeCatalog=false}={}){
 if(!['skills','tasks'].includes(field))throw Error('Unknown keyword field');
 const docs=new Map(),cache=new Map();
 rows.forEach((row,i)=>{const key=row.key||row.job_key|| (row.job_id?`${row.platform||''}:${row.job_id}`:row.row_no??i);if(!docs.has(key))docs.set(key,{row,fragments:[]});docs.get(key).fragments.push(...fragments(row,field));});
 const terms=new Map(),graph=new Map();let covered=0;
 for(const [key,{row,fragments:parts}] of docs){const local=new Map();
  for(const quote of new Set(parts.map(p=>p.quote))){let candidates=cache.get(quote);if(!candidates){candidates=fieldCandidates(quote,field);cache.set(quote,candidates);}
   for(const c of candidates){let t=local.get(c.name);if(!t){t={tf:0,raw:new Set(),quote};local.set(c.name,t);}t.tf++;t.raw.add(c.raw);}
   // Weighted co-occurrence, window 4; never connect different evidence fragments.
   for(let i=0;i<candidates.length;i++){const a=candidates[i].name;if(!graph.has(a))graph.set(a,new Map());for(let j=i+1;j<Math.min(i+4,candidates.length);j++){
    const b=candidates[j].name;if(a===b)continue;if(!graph.has(b))graph.set(b,new Map());graph.get(a).set(b,(graph.get(a).get(b)||0)+1);graph.get(b).set(a,(graph.get(b).get(a)||0)+1);
   }}
  }
  if(local.size)covered++;
  for(const [name,t] of local){let x=terms.get(name);if(!x){x={name,count:0,tf_sum:0,aliases:new Set(),evidence:[]};terms.set(name,x);}x.count++;x.tf_sum+=1+Math.log(t.tf);for(const raw of t.raw)x.aliases.add(raw);
   if(x.evidence.length<3)x.evidence.push({job_key:key,title:row.semantic_evidence?.title||row.job_name||'',quote:t.quote,matched_terms:[...t.raw].filter(raw=>t.quote.includes(raw))});
  }
 }
 const degrees=new Map([...graph].map(([name,edges])=>[name,[...edges.values()].reduce((a,b)=>a+b,0)]));
 let rank=new Map([...graph.keys()].map(k=>[k,1]));
 for(let iteration=0;iteration<30;iteration++){
  const next=new Map();let delta=0;
  for(const [a,edges] of graph){let value=.15;for(const [b,w] of edges)value+=.85*w*(rank.get(b)||0)/(degrees.get(b)||1);next.set(a,value);delta+=Math.abs(value-(rank.get(a)||0));}rank=next;if(delta<1e-5)break;
 }
 const all=[...terms.values()].map(t=>({...t,aliases:[...t.aliases].sort(),rate:docs.size?t.count/docs.size:0,tfidf:t.tf_sum*(Math.log((docs.size+1)/(t.count+1))+1),textrank:rank.get(t.name)||.15}));
 const order=key=>new Map([...all].sort((a,b)=>b[key]-a[key]||a.name.localeCompare(b.name)).map((t,i)=>[t.name,i+1]));
 const tf=order('tfidf'),tr=order('textrank');
 const catalog=all.map(({tf_sum,...t})=>({...t,keyword_score:1/(60+tf.get(t.name))+1/(60+tr.get(t.name)),keyword_version:FIELD_KEYWORD_VERSION})).sort((a,b)=>b.keyword_score-a.keyword_score||a.name.localeCompare(b.name));
 const selected=catalog.slice(0,limit).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh-CN'));
 return {version:FIELD_KEYWORD_VERSION,method:'TF-IDF + TextRank',document_count:docs.size,keyword_document_count:covered,items:selected,...(includeCatalog?{catalog}:{})};
}
