$ErrorActionPreference = 'Stop'
$msgFile = Join-Path $env:TEMP 'commitmsg-manifest.txt'
@'
chore(manifest): declare package metadata (keywords/repository/homepage)

Discovery metadata was missing: no keywords, no repository/homepage. Added
MCP/model-context-protocol/path-of-exile keywords and the canonical repo URLs so npm
viewers and the PoE Copilot market listing can attribute the package.
'@ | Set-Content -Encoding UTF8 $msgFile

$repos = @(
  @{ path = 'E:\worksrc\poe-trade-mcp'; tag = 'v0.1.0' },
  @{ path = 'E:\worksrc\pob-calc-mcp'; tag = 'v0.1.0' },
  @{ path = 'E:\worksrc\poe-ninja-mcp'; tag = 'v0.1.0' },
  @{ path = 'E:\worksrc\PathOfBuildingCommunity\_bdanalysis\poe-character-mcp'; tag = 'v0.3.0' },
  @{ path = 'E:\worksrc\PathOfBuildingCommunity\_bdanalysis\poe1_cn'; tag = 'v0.1.0' }
)
foreach ($r in $repos) {
  Push-Location $r.path
  try {
    git add package.json
    git -c user.name='seagoat' -c user.email='lushiju@gmail.com' commit -q -F $msgFile
    git push -q origin main 2>&1 | Out-Null
    $existing = git tag -l $r.tag
    if (-not $existing) {
      git -c user.name='seagoat' -c user.email='lushiju@gmail.com' tag -a $r.tag -m "PoE Copilot release $($r.tag)"
      git push -q origin $r.tag 2>&1 | Out-Null
    }
    "$(Split-Path $r.path -Leaf): $(git log --oneline -1) | tag $(git tag -l $r.tag)"
  } finally {
    Pop-Location
  }
}
Remove-Item $msgFile
