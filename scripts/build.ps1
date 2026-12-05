$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot
try {
  Write-Host "[poe-copilot] Building core, ui, and server..."
  pnpm build
  Write-Host "[poe-copilot] Running unit tests..."
  pnpm test
  Write-Host "[poe-copilot] Done."
} finally {
  Pop-Location
}
