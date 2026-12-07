param(
  [Parameter(Mandatory=$true)][string]$SourceDatabase,
  [Parameter(Mandatory=$true)][string]$TargetDatabase,
  [string]$Runtime='E:/Codex/work/20261122-hadoop-bridge',
  [string]$Python='E:/Codex/work/job-fastapi/venv/Scripts/python.exe',
  [string]$Batch=''
)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if([IO.Path]::GetFullPath($SourceDatabase) -eq [IO.Path]::GetFullPath($TargetDatabase)){throw '来源数据库与服务库必须隔离'}
if(-not ([IO.Path]::GetFullPath($Runtime).StartsWith('E:\',[StringComparison]::OrdinalIgnoreCase))){throw '运行数据必须放在E盘'}
$env:CAREER_HADOOP_RUNTIME=$Runtime.Replace('\','/')
$env:PYTHONIOENCODING='utf-8'; $env:PYTHONDONTWRITEBYTECODE='1'
$compose=Join-Path $PSScriptRoot 'compose.yaml'
$bridge=Join-Path $projectRoot 'work/hadoop_bridge.py'
function Invoke-Docker {param([Parameter(ValueFromRemainingArguments=$true)][string[]]$DockerArgs) & docker @DockerArgs; if($LASTEXITCODE -ne 0){throw ('Docker步骤失败：'+($DockerArgs -join ' '))} }
function Check-Disk {if((Get-PSDrive -Name E).Free -lt 768MB){throw 'E盘剩余不足768MB，停止后续步骤，已发布批次保留'}}
Check-Disk
New-Item -ItemType Directory -Force -Path "$Runtime/transfer" | Out-Null
Invoke-Docker @('compose','-f',$compose,'up','-d','namenode','datanode')
if(-not $Batch){
  $exportText=& $Python -B $bridge export --source $SourceDatabase --directory "$Runtime/transfer"
  if($LASTEXITCODE -ne 0){throw 'SQLite只读导出失败'}
  $Batch=($exportText | ConvertFrom-Json).batch
}
$batchPath=[IO.Path]::GetFullPath($Batch)
$transferRoot=[IO.Path]::GetFullPath("$Runtime/transfer")+[IO.Path]::DirectorySeparatorChar
if(-not $batchPath.StartsWith($transferRoot,[StringComparison]::OrdinalIgnoreCase)){throw '批次不属于当前运行目录'}
& $Python -B $bridge verify --batch $Batch | Out-Null; if($LASTEXITCODE -ne 0){throw '来源清单校验失败'}
$manifest=Get-Content -LiteralPath (Join-Path $Batch 'manifest.json') -Raw | ConvertFrom-Json
$batchId=$manifest.batch_id
if($batchId -notmatch '^[A-Za-z0-9-]+$'){throw '批次标识无效'}
if(-not (Test-Path -LiteralPath (Join-Path $Batch 'rules.json'))){
  & node (Join-Path $projectRoot 'work/hadoop_prepare_dwd.mjs') $Batch
  if($LASTEXITCODE -ne 0){throw '共享清洗规则适配失败'}
}
$rules=Get-Content -LiteralPath (Join-Path $Batch 'rules.json') -Raw | ConvertFrom-Json
$ruleFile=Join-Path $Batch $rules.file
if((Get-FileHash -LiteralPath $ruleFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $rules.sha256){throw '规则文件摘要不一致'}
Check-Disk
$ods="/career/ods/batch_id=$batchId"
& docker exec career-hadoop-namenode-1 hdfs dfs -test -e $ods
if($LASTEXITCODE -ne 0){
  $stage="/career/staging/$batchId"
  Invoke-Docker @('exec','career-hadoop-namenode-1','hdfs','dfs','-mkdir','-p',$stage,'/career/ods')
  foreach($file in @('manifest.json','jobs.jsonl.gz','tasks.jsonl.gz','memberships.jsonl.gz','labels.jsonl.gz','rules.json',$rules.file)){
    Invoke-Docker @('exec','career-hadoop-namenode-1','hdfs','dfs','-put',"/transfer/$batchId/$file","$stage/$file")
  }
  Invoke-Docker @('exec','career-hadoop-namenode-1','hdfs','dfs','-mv',$stage,$ods)
} else {
  $remote=& docker exec career-hadoop-namenode-1 hdfs dfs -cat "$ods/manifest.json"
  if($LASTEXITCODE -ne 0 -or ($remote | ConvertFrom-Json).files.jobs.sha256 -ne $manifest.files.jobs.sha256){throw '已存在的HDFS批次与本地清单不符'}
}
$metricsFile=Join-Path $Batch 'metrics.json'
if(-not (Test-Path -LiteralPath $metricsFile)){
  Invoke-Docker @('compose','-f',$compose,'--profile','batch','run','--rm','spark','--master','local[2]','--driver-memory','2g','--conf','spark.local.dir=/spark-work','/opt/bridge/etl.py','--batch',$batchId)
}
Invoke-Docker @('exec','career-hadoop-namenode-1','hdfs','dfs','-setrep','-R','-w','1',"/career/results/batch_id=$batchId")
Check-Disk
$ads=Join-Path $Batch 'ads'
if(-not (Test-Path -LiteralPath (Join-Path $ads '_SUCCESS'))){
  Invoke-Docker @('exec','career-hadoop-namenode-1','hdfs','dfs','-get',"/career/results/batch_id=$batchId/ads","/transfer/$batchId/ads")
}
& $Python -B $bridge publish --batch $Batch --ads $ads --target $TargetDatabase
if($LASTEXITCODE -ne 0){throw '服务库发布失败，应用指针未切换'}
