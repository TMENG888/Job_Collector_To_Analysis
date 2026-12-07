# 分类器和可查询岗位目录

现有岗位咨询图新增 `query_catalog` 节点，和 `query_metrics` 并列。目录分支直接从 validate_plan 进入，不经过需要指定岗位的 check_readiness：

```text
validate_plan
  ├─ kind=catalog → query_catalog → compose_answer → validate_evidence
  └─ 指定岗位查询 → check_readiness → query_metrics → compose_answer → validate_evidence
```

工具 `query_role_catalog` 只读，参数严格校验：

| 参数 | 支持值 |
| --- | --- |
| resource | classifiers / datasets |
| status | classifiers 只能 trained_success；datasets 只能 queryable |
| include_job_count | boolean |

意图合同使用 `{type:"catalog",query:{resource,status,include_job_count}}`，转换为 `kind=catalog` 查询计划。不允许 role、task_id、refresh、筛选或其他执行参数。目录查询不继承城市/经验等条件，不覆盖此前岗位咨询计划或待处理问题。

E18：`{resource:"classifiers",status:"trained_success",include_job_count:false}`。读取当前 ready 分类器，使用岗位方向对应的稳定逻辑分类器 ID 去重，不将训练 run ID/历史版本计为新分类器。返回当前版本和来源；明确区分本机训练通过与预置合格，排除在训、失败、淘汰/删除的模型。

E19：`{resource:"datasets",status:"queryable",include_job_count:true}`。遍历当前合格分类器，调用只读 readiness（schedule=false），要求发布代次的分类器版本、校验和及清洗规则均匹配。返回快照 ID、发布时间、版本、岗位数。岗位数统计对应发布代次的 include 成员，并与发布元数据核对；读取失败为 null/unavailable，不是零。未准备的数据单独说明，不算可查询；正常读取到空集才返回 0。

回答直接从目录结果生成 Markdown，并在 validate_evidence 比较原始结果与回答；无需再花费模型 Token 重述一张目录。DeepSeek 用于意图识别。工具参数、目录证据、实际图节点轨迹及费用保存在会话中，LangSmith 保留现有图追踪与 query_role_catalog 工具追踪。

代码：`work/role-catalog-query.mjs`；接入 `insight-query-plan.mjs`、`insight-query-store.mjs`、`insight-task-agent.mjs`、`insight-query-graph.py` 与意图入口。原工作台在目录意图下让出执行权。

测试：`node --test work/test_role_catalog_query.mjs`。真实 E18/E19 顺序会话实测记录位于 `E:/Codex/outputs/2026-11-26-E18-E19目录查询/`；使用源码 HTTP/SSE、真实模型/图与只读发布数据，未重启 8789。
