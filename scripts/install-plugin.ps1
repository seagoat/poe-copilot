$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$SourceDir = Join-Path $RepoRoot "plugin"
$TargetDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\poe-copilot"

Write-Host "[poe-copilot] Installing Antigravity plugin to $TargetDir ..."
if (Test-Path $TargetDir) {
  Remove-Item -Recurse -Force $TargetDir
}
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $SourceDir "*") $TargetDir
Write-Host "[poe-copilot] Plugin installed. Antigravity discovers ~/.gemini/config/plugins/poe-copilot automatically."
