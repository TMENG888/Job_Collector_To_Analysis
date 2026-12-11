param(
    [switch]$CheckOnly,
    [switch]$StatusOnly,
    [ValidateRange(1,120)][int]$StatusTimeoutSec = 30,
    [ValidateRange(1,5)][int]$StatusAttempts = 3,
    [string]$PreviewRoot = 'E:/Codex/work/20261120-hadoop-preview',
    [string]$PreviewProject = 'E:/Codex/work/20261120-job-hadoop',
    [string]$PreviewBase = 'http://127.0.0.1:8789',
    [string]$LogRoot = (Join-Path 'E:/Codex/outputs' ((Get-Date -Format 'yyyy-MM-dd') + '-Hadoop-preview-restart'))
)
$ErrorActionPreference = 'Stop'
$pwshCommand = Get-Command pwsh.exe -ErrorAction SilentlyContinue
if ($pwshCommand) { $shellPath = $pwshCommand.Source }
else { $shellPath = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe' }
if (-not (Test-Path -LiteralPath $shellPath)) { throw 'PowerShell executable not found. Nothing stopped.' }
function Get-LauncherArguments([string]$Path) {
    $source = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
    if ($source -match '\$PSScriptRoot|\$PSCommandPath') { throw "Launcher requires file context: $Path. Nothing stopped." }
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($source))
    return @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand',$encoded)
}
function Get-PreviewStatus([string]$Path) {
    for ($attempt = 1; $attempt -le $StatusAttempts; $attempt++) {
        try { return Invoke-RestMethod ($PreviewBase + $Path) -TimeoutSec $StatusTimeoutSec }
        catch {
            if ($attempt -eq $StatusAttempts) { throw "Cannot verify $Path after $StatusAttempts attempts. Nothing stopped. $($_.Exception.Message)" }
            Write-Warning "Status request $Path failed ($attempt/$StatusAttempts); retrying read-only check."
            Start-Sleep -Milliseconds 500
        }
    }
}
$backendArguments = Get-LauncherArguments "$PreviewRoot/start-backend.ps1"
$desktopArguments = Get-LauncherArguments "$PreviewRoot/start-desktop.ps1"
if ($CheckOnly) {
    Write-Output "Preflight passed. Shell: $shellPath . UTF-8 launchers loaded. Nothing stopped or started."
    return
}
$previewPort = ([uri]$PreviewBase).Port
$listener = @(Get-NetTCPConnection -LocalPort $previewPort -State Listen -ErrorAction SilentlyContinue)
if ($listener.Count -gt 0) {
    $tasks = Get-PreviewStatus '/api/tasks'
    $training = Get-PreviewStatus '/api/insights/training'
    $matching = Get-PreviewStatus '/api/resume-matching?summary=1'
    if (($tasks.activeCount -isnot [int] -and $tasks.activeCount -isnot [long]) -or $tasks.activeCount -lt 0 -or $training.busy -isnot [bool] -or $matching.busy -isnot [bool]) {
        throw 'Task status response is incomplete. Nothing stopped.'
    }
    $state = [pscustomobject]@{activeCount=$tasks.activeCount;trainingBusy=$training.busy;matchingBusy=$matching.busy}
    if ($StatusOnly) { return $state }
    if ($state.activeCount -or $state.trainingBusy -or $state.matchingBusy) { throw 'Preview has running tasks. Nothing stopped.' }
    $previewPid = $listener[0].OwningProcess
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$previewPid"
    $backendFile = Join-Path $PreviewProject 'job_collector_ui/backend/run.py'
    if (-not $owner -or $owner.CommandLine.Replace('\','/').IndexOf($backendFile.Replace('\','/'),[StringComparison]::OrdinalIgnoreCase) -lt 0) {
        throw 'Unexpected owner of preview port. Nothing stopped.'
    }
    $workerFile = Join-Path $PreviewProject 'job_collector_ui/server.mjs'
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$previewPid" | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine.Replace('\','/').Contains($workerFile.Replace('\','/')) }
    Stop-Process -Id $previewPid
    foreach ($child in $children) { Stop-Process -Id $child.ProcessId -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
}
elseif ($StatusOnly) { throw 'Preview is not listening. Nothing stopped.' }
$desktopPattern = [regex]::Escape($PreviewProject.Replace('\','/')) + '/desktop"?(?:\s|$)'
$desktopProcesses = Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine.Replace('\','/') -match $desktopPattern -and $_.CommandLine -notmatch '--type=' }
foreach ($desktop in $desktopProcesses) { Stop-Process -Id $desktop.ProcessId }
New-Item -ItemType Directory -Force -Path $LogRoot | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backend = Start-Process -FilePath $shellPath -ArgumentList $backendArguments -WindowStyle Hidden -RedirectStandardOutput "$LogRoot/$stamp-backend.stdout.log" -RedirectStandardError "$LogRoot/$stamp-backend.stderr.log" -PassThru
$ready = $false
$deadline = (Get-Date).AddSeconds(120)
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    try { $health = Invoke-RestMethod "$PreviewBase/api/backend/health" -TimeoutSec 3; if ($health.status -eq 'ready' -and $health.worker.worker) { $ready=$true; break } } catch {}
    if ($backend.HasExited) { break }
}
if (-not $ready) { throw "Preview did not become ready. See logs in $LogRoot" }
& $shellPath @desktopArguments
if ($LASTEXITCODE -ne 0) { throw "Backend is ready, but desktop launcher failed. See logs in $LogRoot" }
Write-Output "Hadoop preview ready at $PreviewBase . Other ports were not stopped."
