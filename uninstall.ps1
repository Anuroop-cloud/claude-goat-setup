# Remove the GOAT orchestrator from $env:CLAUDE_CONFIG_DIR or ~\.claude. Usage: .\uninstall.ps1 [-Force] [-DryRun]
param([switch]$Force, [switch]$DryRun)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node is required.'; exit 1
}
$nodeArgs = @("$PSScriptRoot\scripts\goat.js", 'uninstall')
if ($Force) { $nodeArgs += '--force' }
if ($DryRun) { $nodeArgs += '--dry-run' }
& node @nodeArgs
exit $LASTEXITCODE
