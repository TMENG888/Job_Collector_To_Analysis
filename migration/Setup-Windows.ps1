param([Parameter(Mandatory=$true)][string]$Destination)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Destination)
$state=Get-Content -LiteralPath (Join-Path $root '.migration-restore-state.json') -Raw | ConvertFrom-Json
if(-not $state.complete){throw '请先完成 restore.py 数据恢复与校验。'}
$project=Join-Path $root 'project'
# Recreate virtualenv launchers against installed, matching Python minor versions.
# Archived site-packages remain available; no API credentials are restored.
foreach($spec in @(@('3.11','backend-venv'),@('3.12','textcnn-venv'),@('3.12','classifier-venv'))){
  & py "-$($spec[0])" -m venv (Join-Path $root "dependencies/$($spec[1])")
  if($LASTEXITCODE -ne 0){throw "请先安装 Python $($spec[0]) 64位以及 Windows Python Launcher。"}
}
foreach($spec in @(@('wordcloud_uie_env','textcnn-venv'),@('role_screening_env','classifier-venv'))){
  $link=Join-Path $project "work/$($spec[0])"
  if(-not (Test-Path -LiteralPath $link)){New-Item -ItemType Junction -Path $link -Target (Join-Path $root "dependencies/$($spec[1])") | Out-Null}
}
$node=Join-Path $root 'dependencies/node/node.exe'
& $node --version
if($LASTEXITCODE -ne 0){throw 'Node 运行时不可用。'}
& (Join-Path $root 'dependencies/backend-venv/Scripts/python.exe') -c 'import fastapi,uvicorn,langgraph'
if($LASTEXITCODE -ne 0){throw '后端 Python 依赖检查失败。'}
& (Join-Path $root 'dependencies/textcnn-venv/Scripts/python.exe') -c 'import torch,transformers'
if($LASTEXITCODE -ne 0){throw 'TextCNN Python 依赖检查失败。'}
$start=@'
param([switch]$Desktop,[switch]$Hadoop)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$project=Join-Path $root 'project'
$preview=Join-Path $root 'runtime/preview'
$env:JOB_UI_DATA_DIR=Join-Path $preview 'data'
$env:JOB_API_RUNTIME=Join-Path $preview 'runtime'
$env:JOB_UI_PORT='8789'
$env:JOB_UI_NODE=Join-Path $root 'dependencies/node/node.exe'
$env:PATH=(Join-Path $root 'dependencies/node')+';'+$env:PATH
$env:JOB_UI_PYTHON=Join-Path $root 'dependencies/classifier-venv/Scripts/python.exe'
$env:JOB_RESUME_MATCHING_DIR=Join-Path $preview 'resume-matching'
$env:JOB_ASSISTANT_SESSIONS_DIR=Join-Path $preview 'assistant-sessions'
$env:JOB_BROWSER_PROFILE_ROOT=Join-Path $preview 'browser-profiles'
$env:TEMP=Join-Path $preview 'temp'
$env:TMP=$env:TEMP
$env:PYTHONDONTWRITEBYTECODE='1'
New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null
if(Get-NetTCPConnection -LocalPort 8789 -State Listen -ErrorAction SilentlyContinue){throw '8789端口已被占用，请先确认现有服务。'}
if($Hadoop){
  $env:CAREER_HADOOP_RUNTIME=(Join-Path $root 'runtime/hadoop').Replace('\','/')
  docker compose -f (Join-Path $project 'scripts/hadoop/compose.yaml') up -d namenode datanode
  if($LASTEXITCODE -ne 0){throw 'Docker/Hadoop启动失败；请检查 Docker Desktop、WSL2 和硬件虚拟化。'}
}
$backend=Join-Path $root 'dependencies/backend-venv/Scripts/python.exe'
$runFile=Join-Path $project 'job_collector_ui/backend/run.py'
$server=Start-Process -FilePath $backend -ArgumentList @('-B',('"'+$runFile+'"'),'--port','8789') -WorkingDirectory $project -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $preview 'backend.stdout.log') -RedirectStandardError (Join-Path $preview 'backend.stderr.log')
$ready=$false
for($attempt=0;$attempt -lt 60;$attempt++){
  $server.Refresh()
  if($server.HasExited){throw ('后端启动失败，请检查 '+(Join-Path $preview 'backend.stderr.log'))}
  try{$null=Invoke-RestMethod -Uri 'http://127.0.0.1:8789/api/state' -TimeoutSec 2; $ready=$true; break}catch{}
  Start-Sleep -Seconds 1
}
if(-not $ready){throw '后端仍在启动，请检查日志后再操作；没有重复启动第二个进程。'}
if($Desktop){
  $env:JOB_DESKTOP_RUNTIME=Join-Path $preview 'desktop-runtime'
  $env:JOB_DESKTOP_BASE_URL='http://127.0.0.1:8789'
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  Start-Process -FilePath (Join-Path $root 'dependencies/electron/electron.exe') -ArgumentList @('"'+(Join-Path $project 'desktop')+'"') -WorkingDirectory $project -WindowStyle Hidden
}
Write-Host '岗位助手已启动：http://127.0.0.1:8789'
'@
[IO.File]::WriteAllText((Join-Path $root 'Start-Application.ps1'),$start,[Text.UTF8Encoding]::new($true))
Write-Host '依赖检查完成。运行 Start-Application.ps1；可增加 -Desktop 和 -Hadoop。在应用中重新填写模型/API密钥；招聘网站如提示登录，请重新登录。'
