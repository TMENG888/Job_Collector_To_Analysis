import {createHash} from 'node:crypto';

export const skillDictionaryVersion='career-skills-tasks-20261124-v2';
const groups={
 languages:['Python|Python3|Python 3','Java','JavaScript|JS|ECMAScript','TypeScript|TS','Go|Golang|Go语言','C语言|C programming','C++|CPP','C#|CSharp','Rust','SQL','R语言|R programming','PHP','Ruby','Scala','Kotlin','Swift','Objective-C','Shell|Bash','PowerShell','Lua','MATLAB','Dart','Perl','汇编语言|Assembly'],
 crawling:['Scrapy','Playwright','Selenium','Puppeteer','Requests|python-requests','httpx','aiohttp','BeautifulSoup|Beautiful Soup|bs4','lxml','XPath','正则表达式|Regular Expression|Regex','浏览器自动化','网页采集|网页抓取|网络爬虫|Web scraping','数据解析|网页解析|HTML解析','断点续采|断点续跑|断点恢复','失败重试|错误重试','代理池|IP代理池','反爬处理|反爬虫|反爬策略','分布式爬虫','验证码识别','JavaScript逆向|JS逆向','接口逆向','抓包分析|网络抓包','Charles','Fiddler','mitmproxy','去重|数据去重','限流|速率限制','异步编程|异步IO|异步I/O','多线程|多线程编程','多进程','并发编程','任务调度|作业调度'],
 agents:['大语言模型|大模型|LLM','RAG|检索增强生成','Agent|智能体','LangChain','LangGraph','LlamaIndex','Dify','Coze|扣子','Flowise','FastGPT','AutoGen','CrewAI','MCP|Model Context Protocol','Function Calling|函数调用|工具调用','Prompt Engineering|提示词工程|提示工程','提示词设计','向量检索|向量搜索','BM25','重排|Rerank|Reranking','Embedding|文本向量化','知识图谱|Knowledge Graph','知识库构建','智能体评测|Agent评测','多智能体|Multi-Agent','工作流编排','上下文管理','会话记忆','模型微调|Fine-tuning|Fine tuning','LoRA','QLoRA','SFT|监督微调','RLHF','DPO','模型蒸馏','模型量化','vLLM','Ollama','TensorRT','Triton','Hugging Face|HuggingFace','Transformers','模型部署','模型训练','语义分块|文本分块'],
 backend:['FastAPI','Flask','Django','Spring|Spring Framework','Spring Boot|SpringBoot','Spring Cloud|SpringCloud','MyBatis','Hibernate','Node.js|NodeJS','Express','NestJS','Gin','gRPC','REST API|RESTful|REST API设计','GraphQL','WebSocket','HTTP','HTTPS','TCP/IP|TCP IP','微服务|Microservices','分布式系统','接口开发|API开发','性能优化','高并发','缓存设计','消息队列','OAuth|OAuth2','JWT|JSON Web Token','RBAC','单点登录|SSO','事务处理','幂等设计','设计模式','数据结构','算法设计'],
 data:['MySQL','PostgreSQL|Postgres','SQLite','Oracle','SQL Server|MSSQL','MongoDB','Redis','Elasticsearch|Elastic Search','OpenSearch','ClickHouse','Doris|Apache Doris','OceanBase','TiDB','Milvus','FAISS','Qdrant','Chroma|ChromaDB','Weaviate','Pinecone','Neo4j','Hadoop','HDFS','Spark|Apache Spark','PySpark','Flink','Hive','HBase','Kafka','RabbitMQ','RocketMQ','Pulsar','Airflow','DolphinScheduler','NiFi','dbt','ETL','数据清洗','数据建模','数据仓库|数仓','数据湖','数据质量','数据治理','数据分析','数据可视化','Pandas','NumPy','SciPy','Scikit-learn|sklearn','PyTorch','TensorFlow','Keras','XGBoost','LightGBM','统计分析','A/B测试|AB测试','机器学习','深度学习','自然语言处理|NLP','计算机视觉|Computer Vision','OpenCV','Tableau','Power BI|PowerBI','Excel','SPSS','SAS'],
 web:['HTML|HTML5','CSS|CSS3','React|ReactJS','Vue|Vue.js|VueJS','Angular','Next.js|NextJS','Nuxt','Svelte','Vite','Webpack','Tailwind CSS|TailwindCSS','Electron','小程序开发','Android','iOS','Flutter','React Native','Unity','Unreal Engine'],
 ops:['Linux','Unix','Windows Server','Docker','Kubernetes|K8s','Git','GitHub Actions','GitLab CI','Jenkins','CI/CD|CICD|持续集成','Nginx','Apache HTTP Server','Ansible','Terraform','Prometheus','Grafana','OpenTelemetry','ELK','日志分析','监控告警|监控报警','自动化部署','容器化','AWS','Azure','阿里云','腾讯云','华为云','服务器运维','网络安全','数据安全','加密算法','权限控制','漏洞扫描','渗透测试'],
 qa:['单元测试|Unit Test','集成测试','接口测试|API测试','自动化测试','性能测试','压力测试','pytest','unittest','JUnit','JMeter','Postman','Appium','Cypress','测试用例设计','缺陷管理','测试开发'],
 embedded:['嵌入式开发','单片机|MCU','STM32','ARM','RTOS','FreeRTOS','嵌入式Linux','驱动开发','PCB设计','FPGA','Verilog','VHDL','UART','SPI','I2C','CAN总线','Modbus','ROS|ROS2','CMake','Makefile','交叉编译','信号处理','电路设计']
};
export const baseSkills=Object.entries(groups).flatMap(([category,terms])=>terms.map(s=>{const [canonical,...aliases]=s.split('|');return {canonical,aliases,category,source:'base'};}));
export const dictionaryHash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const norm=s=>String(s).normalize('NFKC').trim().toLowerCase();
export function buildSkillDictionary(role,training=null,profiles={}){
 const entries=structuredClone(baseSkills),warnings=[],owners=new Map();
 const register=entry=>{for(const a of [entry.canonical,...entry.aliases])owners.set(norm(a),entry);};entries.forEach(register);
 const schema=training?.schema;
 if(schema&&schema.role!==role)throw Error('岗位技能规范与目标分类器不一致');
 const add=(canonical,aliases,source)=>{
  if(typeof canonical!=='string'||!canonical.trim()||canonical.length>80)return;
  const names=[canonical,...aliases].filter(x=>typeof x==='string'&&x.trim()&&x.length<=80);
  const existing=[...new Set(names.map(n=>owners.get(norm(n))).filter(Boolean))];
  if(existing.length>1){warnings.push(`跳过冲突同义组：${canonical}`);return;}
  const entry=existing[0]||{canonical:canonical.trim(),aliases:[],category:'role',source};
  if(!existing.length)entries.push(entry);
  entry.aliases=[...new Set([...entry.aliases,...names.filter(x=>norm(x)!==norm(entry.canonical))])];register(entry);
 };
 for(const n of schema?.semantics?.skills?.normalization||[])add(n.canonical,n.aliases||[],'classifier-schema');
 for(const term of schema?.retrieval?.skill_keywords||[])add(term,[],'classifier-skill-keyword');
 for(const profile of Object.values(profiles))for(const tag of profile.skills||[])add(tag.name,[],'shared-jd-skill');
 const taskEntries=[...new Set(Object.values(profiles).flatMap(p=>(p.tasks||[]).map(t=>t.name)))].sort();
 const value={version:skillDictionaryVersion,role,training:training?{id:training.id,sha256:training.sha256,classifierVersion:training.classifierVersion}:null,entries,taskEntries,warnings};
 return {...value,hash:dictionaryHash(value)};
}
