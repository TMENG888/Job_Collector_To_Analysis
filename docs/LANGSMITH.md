# LangSmith 工作流监控

当前覆盖岗位助手 `/api/assistant/chat`：请求 → 意图模型 → 意图校验 → LangGraph 路由及各节点 → 查询工具 → 回答。Python 图和 Node 请求通过 LangSmith 追踪头关联；会话 ID 作为 `thread_id`，可查看多轮记录。节点输入输出包含查询计划、就绪状态、证据与回答，不包含模型私有思考。

## 本机配置

美国区默认项目 `job-consultation-agent`：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "E:\Codex\work\20261120-job-hadoop\scripts\configure-langsmith.ps1"
```

按提示输入 LangSmith API Key，不回显。密钥使用 Windows DPAPI 当前用户加密，保存在当前预览数据目录的 `assistant_private/langsmith.json`，不提交 Git。其他实例用 `-DataDir`，欧洲区用 `-Region EU`，其他项目用 `-Project`；组织级 Key 如需指定 Workspace，传 `-WorkspaceId`。设置写入后，新版服务下一次请求自动读取。

也支持标准环境变量 `LANGSMITH_TRACING=true`、`LANGSMITH_API_KEY`、`LANGSMITH_ENDPOINT`、`LANGSMITH_PROJECT`、`LANGSMITH_WORKSPACE_ID`。自建服务可用这些变量指定地址。`LANGSMITH_TRACING=false` 优先关闭追踪，未配置密钥时不外发。

## 验证

安装项目 Node 依赖与 backend/requirements.txt 中的 Python 依赖；使用原有项目依赖安装方式，保留 node_modules 目录或链接。源码更新后需重启空闲后台加载，不中断采集/训练。

```powershell
node "E:\Codex\work\20261120-job-hadoop\work\check_langsmith.mjs" "E:\Codex\work\20261120-hadoop-preview\data"
```

该命令验证项目访问权限，不存在时创建指定项目；上传一条合成 LangGraph 流程并读回根记录。不调用 DeepSeek/Qwen，不读取简历或生产岗位库。只有输出 `connected:true` 才表示验证成功；返回可打开的 trace_url。

`GET /api/assistant/observability` 返回配置状态，不返回密钥。enabled 仅表示配置可用，不等于云端已验证。普通后台请求不会阻塞等待云端上报。请求失败不因追踪重试而重复执行；Python 子进程在业务结束后最多留 5 秒刷新日志，网络异常可能丢失追踪，业务结果仍返回。

## 查看内容

在 LangSmith 对应区域打开项目的 Tracing，按 thread_id 筛选会话。查看 `job_consultation` 根节点，展开 `intent_recognition`、`intent_model`、`validate_intent`、`insight_dispatch`、`job_insight_graph`。图内含 `validate_plan`、`check_readiness`、`query_metrics` / `prepare_gap`、`compose_answer`、`validate_evidence`。查询工具显示各子问题参数、代次和统计结果。

`validate_intent` 会保存模型结构化输出及校验结果，`conflicting_route` 标记错误。因此尚未进入图的失败也可定位。本次接入没有改变意图判断规则。意图模型记录真实 usage；应用回答中的费用仍是应用估算，不代表 LangSmith 或模型厂商账单。

联系方式、常见密钥格式会脱敏，简历文件字段、鉴权字段和 reasoning_content 被排除。追踪包含脱敏后的咨询内容及查询数据，保存在所选 LangSmith 区域；文本脱敏不能保证识别所有自然语言个人信息。数组最多保留 100 项，字符串最多 16000 字符。该监控不是长期采集/分类器训练的全链路追踪，独立后台任务仍查看应用任务日志。

关闭：运行同一配置脚本加 `-Disable`；不会删除已有云端历史。

本地回归：`node --test work/test_assistant_observability.mjs work/test_assistant_intent_api.mjs work/test_insight_query_agent.mjs`。测试使用本地模拟追踪服务，无云端密钥、无付费模型调用。
