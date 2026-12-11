// Technical entity taxonomy for retrieval, not a user-intent router. Unknown
// entities remain searchable without a category filter and are never relabelled.
export const technologyCategories={
 language:['Python','Java','Go','Golang','JavaScript','TypeScript','C','C++','C#','Rust','Scala','Kotlin','PHP','Ruby','R'],
 web_framework:['FastAPI','Flask','Django','Tornado','Sanic','Starlette','Spring Boot','SpringBoot','Spring MVC','Spring','Express','Express.js','NestJS','Nest.js','Gin','Echo','Koa','Koa.js','Laravel','Rails','Ruby on Rails','ASP.NET','ASP.NET Core','Quarkus','Micronaut','Fiber','Fastify','Hapi','Bottle','Falcon'],
 agent_framework:['LangChain','LangGraph','LlamaIndex','AutoGen','CrewAI','Semantic Kernel','Dify','FastGPT','Spring AI','Eino','AgentScope','MetaGPT','OpenAI Agents SDK','Haystack','LangServe','Flowise'],
 storage:['MySQL','PostgreSQL','Redis','MongoDB','Oracle','SQLite','SQL Server','Elasticsearch','Milvus','Chroma','Pinecone','Qdrant','Weaviate','pgvector','FAISS','TiDB','ClickHouse','HBase','Hive','HDFS','Neo4j','向量数据库','关系型数据库','数据库'],
 messaging:['Kafka','RabbitMQ','RocketMQ','ActiveMQ','Celery','Dramatiq','RQ','BullMQ','消息队列','任务队列'],
 operations:['Docker','Kubernetes','K8s','Nginx','Prometheus','Grafana','ELK','OpenTelemetry','Jaeger','Zabbix','Jenkins','GitLab CI','Terraform','Ansible','监控告警','日志分析'],
};
export const normalizeKeyword=s=>s.normalize('NFKC').toLowerCase().replace(/[\s_-]+/g,'');
const classes=new Map(Object.entries(technologyCategories).flatMap(([category,terms])=>terms.map(term=>[normalizeKeyword(term),category])));
export const keywordCategory=item=>classes.get(normalizeKeyword(item.name))||(item.aliases||[]).map(a=>classes.get(normalizeKeyword(a))).find(Boolean)||'unclassified';
export const technologyCategoryContract='keyword_search可用categories限定技术层次，取值language（编程语言）、web_framework（Web服务端框架：提供HTTP接口、路由、请求响应和服务端业务结构）、agent_framework（智能体编排框架：模型调用、工具执行及Agent工作流）、storage（存储与检索组件）、messaging（消息与后台任务组件）、operations（部署与运行监控组件）。不限定时为空数组。后端框架指web_framework；不能因框架运行在服务端就归入web_framework。仅选择用户本项关注的层次，不把相邻类别一起选入。不同类别需求分别查询。工具分类来自已登记技术实体；类别未登记的词仍可不带categories检索，未登记不等于不存在。';
