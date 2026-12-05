$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot
try {
  node packages/server/dist/index.js --selftest
} finally {
  Pop-Location
}
