# Remove /wolf from $env:CLAUDE_CONFIG_DIR or ~\.claude. Usage: .\uninstall.ps1 [-DryRun]
param([switch]$DryRun)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Error 'node is required.'; exit 1 }
$nodeArgs = @("$PSScriptRoot\scripts\wolf.js", 'uninstall')
if ($DryRun) { $nodeArgs += '--dry-run' }
& node @nodeArgs
exit $LASTEXITCODE
