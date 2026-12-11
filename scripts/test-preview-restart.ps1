param([string]$RestartScript = (Join-Path $PSScriptRoot '../scripts/restart-hadoop-preview.ps1'))
$ErrorActionPreference = 'Stop'
$global:previewRestartTestState = @{scenario='';matchingCalls=0;httpCalls=0;stops=0;starts=0}
$global:previewRestartTestState.matchingCalls = 0
$global:previewRestartTestState.httpCalls = 0
$global:previewRestartTestState.stops = 0
$global:previewRestartTestState.starts = 0
function Get-NetTCPConnection { param($LocalPort,$State,$ErrorAction) if ($global:previewRestartTestState.scenario -ne 'offline') { [pscustomobject]@{OwningProcess=12345} } }
function Stop-Process { param($Id,$ErrorAction) $global:previewRestartTestState.stops++; throw 'Unexpected stop' }
function Start-Process { param($FilePath) $global:previewRestartTestState.starts++; throw 'Unexpected start' }
function Start-Sleep { param($Milliseconds,$Seconds) }
function Invoke-RestMethod {
    param($Uri,$TimeoutSec)
    $global:previewRestartTestState.httpCalls++
    if ($TimeoutSec -ne 30) { throw 'Unexpected timeout setting' }
    if ($Uri.EndsWith('/api/tasks')) { return [pscustomobject]@{activeCount=0} }
    if ($Uri.EndsWith('/api/insights/training')) { return [pscustomobject]@{busy=$false} }
    if (-not $Uri.EndsWith('/api/resume-matching?summary=1')) { throw 'Heavy matching endpoint must not be used' }
    $global:previewRestartTestState.matchingCalls++
    if ($global:previewRestartTestState.scenario -eq 'retry' -and $global:previewRestartTestState.matchingCalls -lt 3) { throw 'Simulated transient timeout' }
    if ($global:previewRestartTestState.scenario -eq 'failure') { throw 'Simulated permanent timeout' }
    if ($global:previewRestartTestState.scenario -eq 'incomplete') { return [pscustomobject]@{} }
    return [pscustomobject]@{busy=($global:previewRestartTestState.scenario -eq 'busy')}
}
function Assert-True($Condition,[string]$Message) { if (-not $Condition) { throw $Message } }
$checks = @()
$global:previewRestartTestState.scenario='preflight'
& $RestartScript -CheckOnly | Out-Null
Assert-True ($global:previewRestartTestState.httpCalls -eq 0) 'Preflight must not query services'
$checks += 'preflight has no service side effects'
foreach ($case in @('idle','retry','busy','failure','incomplete','offline')) {
    $global:previewRestartTestState.scenario=$case;$global:previewRestartTestState.matchingCalls=0;$caught=$null;$state=$null
    try {
        if ($case -eq 'busy') { & $RestartScript | Out-Null }
        else { $state = & $RestartScript -StatusOnly }
    } catch { $caught=$_.Exception.Message }
    if ($case -in @('idle','retry')) {
        Assert-True (-not $caught) "$case failed: $caught"
        Assert-True ($state.activeCount -eq 0 -and $state.matchingBusy -eq $false) 'Idle status must be explicit'
        Assert-True ($global:previewRestartTestState.matchingCalls -eq $(if($case -eq 'retry'){3}else{1})) 'Unexpected read retry count'
    } else {
        Assert-True ($caught -like '*Nothing stopped*') "$case must stop safely with an explanatory message"
        if ($case -eq 'failure') { Assert-True ($global:previewRestartTestState.matchingCalls -eq 3) 'Retries must be bounded' }
    }
    Assert-True ($global:previewRestartTestState.stops -eq 0 -and $global:previewRestartTestState.starts -eq 0) 'No process may change during these checks'
    $checks += $case
}
Write-Output ("PASS {0} restart scenarios; no real HTTP or process changes" -f $checks.Count)
