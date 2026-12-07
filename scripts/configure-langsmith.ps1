param(
  [string]$DataDir = 'E:/Codex/work/20261120-hadoop-preview/data',
  [string]$Project = 'job-consultation-agent',
  [ValidateSet('US','EU')][string]$Region = 'US',
  [string]$WorkspaceId = '',
  [switch]$Disable
)
$ErrorActionPreference='Stop'
$directory=Join-Path $DataDir 'assistant_private'
$target=Join-Path $directory 'langsmith.json'
if($Disable){
  if(Test-Path -LiteralPath $target){
    $config=[IO.File]::ReadAllText($target,[Text.Encoding]::UTF8)|ConvertFrom-Json
    $config.enabled=$false
    [IO.File]::WriteAllText($target,($config|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
  }
  Write-Host 'LangSmith disabled for subsequent requests.'
  exit
}
Write-Host ('Project: '+$Project+' / Region: '+$Region)
Write-Host 'Traces include redacted questions, plans, node state and results. Resume files and API keys are excluded.'
$secureKey=Read-Host 'Paste LangSmith API Key (hidden)' -AsSecureString
$pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
try{
  $key=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  if($key.Length -lt 12 -or $key -match '\s'){throw 'Invalid API key format.'}
  Add-Type -AssemblyName System.Security
  $bytes=[Text.Encoding]::UTF8.GetBytes($key)
  try{$encrypted=[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))}
  finally{[Array]::Clear($bytes,0,$bytes.Length)}
}finally{
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  $key=$null
  $secureKey.Dispose()
}
$endpoint=if($Region -eq 'EU'){'https://eu.api.smith.langchain.com'}else{'https://api.smith.langchain.com'}
$config=@{version=1;enabled=$true;project=$Project;endpoint=$endpoint;workspaceId=$WorkspaceId;encrypted_key=$encrypted}
[IO.Directory]::CreateDirectory($directory)|Out-Null
$temporary=$target+'.'+[Guid]::NewGuid().ToString()+'.tmp'
try{
  [IO.File]::WriteAllText($temporary,($config|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $temporary -Destination $target -Force
}finally{if(Test-Path -LiteralPath $temporary){Remove-Item -LiteralPath $temporary}}
Write-Host ('Saved encrypted credential: '+$target)
Write-Host 'The updated backend loads this configuration on the next chat request.'
