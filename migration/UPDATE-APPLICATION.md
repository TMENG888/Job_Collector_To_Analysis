# 更新已恢复的岗位工作台

适用于使用 2026-12-13 私有 main `0241a30` 或源码 main `c0115b9` 的 Windows 工作台。更新器也识别已经单独删除失效 import 的版本。新机器首次恢复大文件与会话时，先按本目录 README 和 REPAIR 完成恢复，再更新应用代码。

假设恢复目录为 `G:\Dev\job-collector\app`，其中 `project` 放应用源码，`runtime` 放业务数据，`dependencies` 放已有运行时。将本次发布仓库检出到单独目录，或将本次应用更新 ZIP 解压到单独目录。在包含 `migration` 的发布目录打开 PowerShell。

```powershell
$root = 'G:\Dev\job-collector\app'
$project = Join-Path $root 'project'
py -3.11 migration/update_application.py --project $project
```

检查会校验发布文件和目标文件摘要。出现 `Unexpected target files` 时，按列出的文件核对本机改动。检查通过后，等运行中的任务结束，关闭目标工作台及其 8789 服务，再执行以下命令。写入前会在 `project` 的同级目录保存被替换的原文件和 `changes.json`。再次检查应显示 `0 to update`。

```powershell
py -3.11 migration/update_application.py --project $project --apply
if ($LASTEXITCODE -ne 0) { throw '应用更新未完成' }
$node = Join-Path $root 'dependencies/node/node.exe'
Push-Location $project
try {
    & $node --input-type=module -e "await import('./work/managed_browser.mjs'); await import('./work/consultation-answer.mjs'); await import('./work/profile_panel.mjs')"
    if ($LASTEXITCODE -ne 0) { throw '项目运行依赖检查失败，请检查 Node 版本和依赖安装' }
} finally { Pop-Location }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$root\Start-Application.ps1" -Desktop
& $node migration/verify-application.mjs --project $project
```

发布验证使用 Windows、Node 22.19 和 Python 3.11 后端。原迁移包包含 Node 运行时和应用依赖。全新源码检出可在干净目录执行 `npm ci --no-audit --no-fund` 安装锁定的 Node 依赖。后端依赖见 `job_collector_ui/backend/requirements.txt`。FastAPI 将自己的 Python 路径传给 LangGraph，已有 `JOB_GRAPH_PYTHON` 配置优先。

默认使用原北京 MaaS 服务。需要使用公共北京 DashScope 时，可在启动工作台前，在同一个 PowerShell 设置 `$env:JOB_QWEN_SERVICE_ORIGIN='https://dashscope.aliyuncs.com'`。标注和向量接口分别追加各自的 API 路径。切换端点会改变向量缓存的身份。请在新机应用设置中保存对应工作空间的 Key。

启动后可以运行两个真实模型探针。命令发送一条合成岗位描述和一个短语，并输出 HTTP 结果、Token 用量及估算费用。

```powershell
& $node migration/verify-application.mjs --project $project --data-dir "$root\runtime\preview\data" --models
```

打开原咨询会话，从右侧画像面板选用一份画像，再继续推荐。核对原来的会话数量、岗位库和画像列表。回退时关闭服务，将备份中 `changes.json` 列出的旧文件按相对路径复制回 `project`；对于原摘要为 `null` 的新增文件，只在当前内容仍为所列新版本时移除。
