# Remove GOAT routing from $env:CLAUDE_CONFIG_DIR or ~\.claude. Usage: .\uninstall.ps1 [-Force]
param([switch]$Force)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node is required.'; exit 1
}
$nodeArgs = @("$PSScriptRoot\scripts\goat.js", 'uninstall')
if ($Force) { $nodeArgs += '--force' }
& node @nodeArgs
exit $LASTEXITCODE
