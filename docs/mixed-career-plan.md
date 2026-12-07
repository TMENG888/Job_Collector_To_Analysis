# 混合人岗匹配与市场咨询

整轮路由增加 `career_plan`，内部按目标和依赖展开实际 LangGraph 节点，不再把个人推荐放进统计 background。独立薪资/数量问题继续使用 consultation，提到个人背景本身不是匹配授权。

每个 target 保存独立 role_id、role、filters、count、market_metrics 和 market_when。count 是最多推荐数量（默认 3）；证据不足不凑数。偏好保留用户原话，未毕业不直接转换成经验组，模糊薪资不产生数值下限。

执行路径：读取当前有效画像 → 每目标读取同版本发布岗位并做 BM25/技能匹配 → DeepSeek 核验候选 JD → 按需读取市场指标 → 综合回答。画像读取完成后分出各目标，查询依赖各自核验，最终回答汇合全部分支。Python LangGraph 调度，Node RPC 执行；状态和节点依赖保存在 turn.trace、result.plan 中。

具体实现：

- `work/career_plan_contract.mjs`：计划合同与依赖；明确个人具体推荐漏入统计时拒绝计划，意图入口最多修复一次并记录两次费用。
- `work/career-plan-graph.py`：实际 LangGraph DAG；节点交换简短回执，完整证据保存在 Node 请求内。
- `work/mixed-career-agent.mjs`：画像读取、召回、JD 核验、市场数据和最终回答。使用已有画像，不更新版本、不覆盖原匹配结果。
- `work/insight-query-store.mjs`：读取 include 成员、facts 和当前源 JD；限定发布代次、分类器与清洗版本。原文哈希变化或已删除则跳过，不能把旧分类决定套到新 JD。
- `work/job_assistant_http.mjs`、`job_collector_ui/server.mjs`：在旧工作台与单统计分支之前接入；JSON、SSE 均支持。
- 上下文保存在 matching、consultation 两个分区，保留画像版本、目标范围、候选引用与发布代次；原有全局匹配筛选不被混合目标覆盖。编辑历史时一并回滚 careerPlan/careerResult。

核验包含双边技能原文、在读资格、职责范围及待确认项。引用允许来自标题、正文、薪资、学历、经验原始字段。单条无效引用/明确条件冲突只剔除该条，合格候选保留。未完整提取要求的岗位不产生虚假的百分比。学生资格未知不能写成确定可投。候选最多核验 18 条，属于有限召回推荐，不宣称全市场最优。

数据缺失或某分支失败保留其他分支结果；缺分类器可复用已有前置检查准备训练/采集确认卡，不能自动启动。模型费用与意图费用合并入该轮并可通过费用查询追溯。

验证命令：`node --test work/test_mixed_career.mjs`。真实 M14 报告在 `E:/Codex/outputs/2026-11-26-M14混合任务/`，使用源码 HTTP、真实 DeepSeek、真实 LangGraph、隔离加密会话及只读发布岗位。测试未重启 8789，不代表当前桌面进程已加载新版。
