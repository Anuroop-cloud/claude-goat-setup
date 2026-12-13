# Install the GOAT orchestrator into $env:CLAUDE_CONFIG_DIR or ~\.claude. Usage: .\install.ps1 [-Force] [-DryRun]
param([switch]$Force, [switch]$DryRun)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node is required (it merges settings.json and runs the hooks).'; exit 1
}
$nodeArgs = @("$PSScriptRoot\scripts\goat.js", 'install')
if ($Force) { $nodeArgs += '--force' }
if ($DryRun) { $nodeArgs += '--dry-run' }
& node @nodeArgs
exit $LASTEXITCODE
