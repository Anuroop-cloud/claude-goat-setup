# Install GOAT routing into $env:CLAUDE_CONFIG_DIR or ~\.claude. Usage: .\install.ps1 [-Force]
param([switch]$Force)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node is required (it merges settings.json and runs the hooks).'; exit 1
}
$nodeArgs = @("$PSScriptRoot\scripts\goat.js", 'install')
if ($Force) { $nodeArgs += '--force' }
& node @nodeArgs
exit $LASTEXITCODE
