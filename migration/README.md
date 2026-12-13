# 完整私有迁移备份

源码保存在本仓库 `main`；大文件保存在本仓库的私有 Release 分卷附件中。只有 Release 出现 `migration-manifest.json` 且 `complete=true`，才表示该快照已经上传完毕。草稿或只有部分附件不能作为完整备份。

## 开发机备份

先运行 `py -3.11 migration/backup.py --inventory` 核对数据源；暂停项目服务、后台写入进程和 Hadoop 容器后，再运行 `py -3.11 migration/backup.py`。备份过程中保持源文件不变。

上传状态、清单、128 MiB 临时分卷和 `quiesced.json` 存放在 `E:/Codex/outputs/2026-12-07-完整项目迁移/upload-state/`，不能放入项目源目录。停机核实后在该目录写入带有本次 `snapshotId` 和 `writersStopped: true` 的 `quiesced.json`；标记不能替代实际停机。断点续传必须保留同一标记和 `backup-state.json`。仅有预检附件的空草稿可以复用，已有快照分卷的 Release 必须使用其匹配状态恢复，不能覆盖。

SQLite 的 WAL 内容由逻辑快照导出，WAL/SHM 文件不参与文件归档或源文件指纹，避免数据库读取引起共享内存文件变化而误报快照变动。正文和数据库主文件仍执行前后变化校验。

## 新电脑恢复

1. 准备 Windows 11 x64、Python 3.11 与 3.12（含 `py` 启动器）、Git；使用 Hadoop 时另装 Docker Desktop/WSL2，并开启虚拟化。安装 Chrome/Edge 以满足采集浏览器需要。
2. 登录具有本私有仓库读取权限的 GitHub 账号，克隆本仓库。恢复脚本使用 Git 凭据管理器，或从 `GH_TOKEN` 环境变量读取 GitHub 凭据；不要把 token 写入脚本或提交到仓库。
3. 选择空的恢复目录，建议数据盘至少留有 200GB 可用空间：

```powershell
py -3.11 migration/restore.py --destination "E:/JobCollectorMigration"
powershell -NoProfile -ExecutionPolicy Bypass -File migration/Setup-Windows.ps1 -Destination "E:/JobCollectorMigration"
powershell -NoProfile -ExecutionPolicy Bypass -File E:/JobCollectorMigration/Start-Application.ps1 -Desktop -Hadoop
```

恢复时逐卷验证 SHA256，逐库核对行数与 SQLite 完整性，并将已知运行路径改写到新目录。下载缓存逐卷释放，不需要同时保留完整压缩包和解压副本。中断后可使用相同参数继续已完成的数据库阶段；文件归档未完成时会重新解开该阶段。

## 包含与排除

- 包含当前项目文件、生产 TextCNN 模型、岗位分类模型、岗位服务库、处理缓存、采集任务及独立备份、简历/会话/画像、人岗匹配历史、向量索引、Hadoop 数据、项目依赖及招聘网站浏览器资料。
- 不包含大模型和 LangSmith 等服务的 API Key，包含加密保存的旧 Key 也会移除。恢复后需要重新填写。
- SQLite 使用逻辑一致性备份，WAL 中已提交内容合入导出；旧 WAL/SHM 不随主库重放。运行锁和进程标记由新电脑重新生成。具体排除项记录在清单中。
- Git 内部对象、GitHub 凭据以及 Codex 自身的开发工具环境不属于本应用迁移范围。项目目录中的 Junction 会映射为相应依赖；不会把原电脑整个 `.codex` 目录打包。
- 根据用户选择保留招聘网站 Cookie 和浏览器资料。但 Windows DPAPI／浏览器加密绑定原机器或账号，复制资料不能保证免登录；新电脑可能仍需人工登录。
- Python 虚拟环境需要匹配版本的基础 Python，恢复脚本会重建启动器并复用已归档依赖。Docker 镜像按 Compose 中固定版本重新拉取，不包含整个 Docker Desktop 虚拟磁盘。

这是单机迁移快照，并不表示新机器上的浏览器、驱动、登录态和模型网络连接已经验收。首次启动应检查岗位库行数、一个 JD 的三字段、一个只读咨询和一个小范围采集，再启用批量任务。

## 异机恢复修复（2026-12-11）

已恢复该快照的机器，使用 [修复包说明](REPAIR.md) 迁移 DPAPI 保护的历史会话、补齐官方 Electron，并诊断缓存路径与规则版本。会话迁移口令独立保存在开发机，不上传 GitHub；目标机保留新增及冲突会话。快照 `complete=true` 仅表示文件及数据库上传完整，不能替代跨机器解密、桌面启动与业务功能验收。

后续备份对 Electron 先逐文件匹配 `electron-integrity.json` 中的官方发行文件 SHA256，已验证文件只做已知凭据精确扫描，避免将二进制符号中的 `sk-` 误判为真实 Key。文件偏离官方清单会停止备份，不能仅靠文件名豁免。压缩二进制扫描同时支持 gzip、zlib 及旧 joblib `ZF` 封装。

已恢复的工作台更新应用源码，请使用 [Windows 应用更新说明](UPDATE-APPLICATION.md)。
