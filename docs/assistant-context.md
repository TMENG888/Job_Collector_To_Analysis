# 岗位助手上下文分区与历史回查

实施日期：2026-11-25。政策版本：`partitioned-v2-primary-task`。继续使用现有 LangGraph 和本机会话加密，不引入 Pi 运行时。

## 数据与模型视图

`state.contextMemory` 分为 consultation、collection、training、matching。各区保存自己的最近轮次、业务焦点与 sourceTurnIds；咨询区另存查询计划、条件来源、显式清除记录、未完成子任务和 evidenceRefs。采集/训练的执行授权仍由现有确认卡和后台状态校验决定。

路由请求包含各领域最近四轮、结构化焦点与最近咨询计划。旧系统混合 history 只用于未迁移会话的兼容。业务原记录、结构化条件、模型本轮可见文本分别管理。原先 career/action 混用的模型合同改为互斥 type：consultation、collection、matching、reference、clarify；内部兼容旧响应。仅将 career/followup 安全归一为咨询承接，不将它解释为采集授权。

双城薪资追问编译成独立城市的 salary 查询。同一方向的一组统计复用 readiness 返回的 publication，避免查询过程跨数据代次。显式空城市/省份数组清除地域；岗位变化不从旧岗位继承条件。

## 存储、编辑与回查

会话文件仍使用原有 AES-GCM、Brotli 和 Windows DPAPI。80轮是热窗口，超窗记录写入同目录 `<会话ID>.archive/` 加密文件。先写归档再提交热窗口；活跃 archiveIds 决定可查询范围，孤立文件不可通过接口读取。编辑掉的轮次保存到加密审计归档，不加入活跃历史，不能恢复旧确认授权。

稳定轮次ID以 turnId 为主；早期没有ID的消息按原时间、提问和回答生成稳定摘要ID。兼容旧前端的 legacy:index:time 编辑ID。旧版本已经丢弃的历史无法恢复。

POST `/api/assistant/session` 新增只读操作：

- `{"action":"history","id":"会话ID","offset":0,"limit":20}`：从最早活跃记录分页读取，最多40条，返回next。
- `{"action":"evidence","id":"会话ID","ref":"原结果ref","position":2}`：按原结果顺序读取；统计引用返回原统计及数据版本。

模型另可调用 read_conversation_history、read_saved_result，每次最多20条。读取限定在当前会话的活跃记录，不接受文件路径或SQL。新版的 reference 意图直接读取已有结果，不重新检索。保存了原列表顺序与证据内容；来源未提供数据库 generation 时保留空值，不伪造版本。

## 自动摘要

先选择历史和折叠工具结果，再按UTF-8体积保守估算Token。路由视图超过约6000估算Token时，调用当前配置模型摘要较早条目，保留各领域最近轮次及全部结构化条件。此阈值是输入容量策略，与费用预算无关；并非模型厂商Tokenizer的精确计数。

摘要包含来源ID、内容指纹、政策版本、模型及实际返回的Token用量。来源一致时复用；历史编辑恢复先前状态。摘要不覆盖硬条件，也不作为执行授权。摘要失败时保留结构化条件与近期对话，返回历史不足说明，不重复业务操作。账单展示将摘要请求和意图请求合计，缺少usage时显示未知。

当前摘要面向路由视图；早期原始记录仍通过归档回查，不把全会话长期压成一份不可追溯的文本。旧会话首次读取在内存迁移，正常提交时才保存新结构。

## 观测与测试

LangSmith 记录 policy、revision、includedIds、summarizedIds、excludedReasons、stateDiff、compact_context 与查询节点。原始附件、密钥不进入这些结构。

本地回归：

```powershell
node --test work/test_assistant_context.mjs work/test_assistant_intent_api.mjs work/test_assistant_message_revision.mjs work/test_job_assistant_sessions.mjs work/test_insight_query_agent.mjs work/test_career_workspace.mjs work/test_assistant_observability.mjs
```

显式付费验证脚本：`work/test_assistant_context_live.mjs --paid --output <绝对输出目录>`，调用本机配置模型，固定读取指定评测代次，使用独立加密测试会话。它不执行采集、训练或匹配任务。应用接口端到端验证和本次费用另见交付报告。


## 2026-11-26：E06 主咨询与补充任务

`state.consultationTask` 保存稳定ID、原查询计划、原问题、状态和关联确认卡ID；`state.insightPending.taskId` 指向同一主任务。采集、训练卡保存 `parentTaskId`，领域记忆的 `activeUserTask` 指向主咨询。任务状态不以历史回答为准。

岗位咨询返回补采卡时仍归 consultation；关联卡的确认、取消回执也保留主咨询。明确查询或管理采集任务时仍切换 collection，不能让旧咨询抢占新任务。历史上被卡片类型误分区的最近咨询轮，可在续问路由时恢复咨询归属，不改写历史原回答。

意图合同新增 `consultation_status`，只接受已保存的主任务ID（省略时使用唯一未完成咨询）。明确短续问可以直接恢复结构化主任务；更多口语表达由模型选择此合同。没有未完成咨询或ID不匹配时不执行该流程。

LangGraph路径：

- `validate_plan → check_readiness → query_metrics → compose_answer → validate_evidence`：已有发布数据，直接继续未完成查询，不等待后台采集。
- `validate_plan → check_readiness → check_related_tasks → prepare_gap → validate_evidence`：不可查，读取本会话关联卡/采集任务/训练任务的实时状态。
- 部分方向可查时，`check_related_tasks` 后进入 `query_metrics`，保留已可用方向结果。

`check_readiness` 使用 `schedule:false`，状态追问不调度新的清洗、采集或训练。`check_related_tasks` 用确认卡ID定位对应采集任务ID或训练job ID，不使用当前焦点或同名任务代替；读取失败明确报告，不把历史成功当实时成功。仅准备确认卡、过期、取消、采集中、训练中、分类中及发布失败分别处理。原卡和主任务ID保持稳定，状态询问不生成替代卡片。

历史 `role_id:null` 在继续查询时重新以完整岗位名称核验当前目录，避免新分类器已经发布却仍被旧“缺分类器”标记永久阻断；不会扩大成相近岗位。

回答模型只可引用已有查询证据ID，无证据的说明使用空refs。查询任务编号不能作为证据引用。`result.node_trace`、`result.related_statuses` 与工具trace记录节点、关联ID和检查时间；实际工具调用同步发送LangSmith（本地结果不依赖远端追踪是否上传成功）。

新增回归：`work/test_consultation_status.mjs`。验收材料：`E:/Codex/outputs/2026-11-26-E06咨询续查`。真实复测不确认采集或训练，因此只能确认当前缺数据场景的续问处理通过；发布后的回答分支通过受控数据测试，不冒充真实专门岗位已完成采集。
