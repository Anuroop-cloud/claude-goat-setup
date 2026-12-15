# Install /wolf into $env:CLAUDE_CONFIG_DIR or ~\.claude. Usage: .\install.ps1 [-DryRun] [-BackupAll] [-Force] [-RemoveGoat] [-SetModel sonnet]
param([switch]$DryRun, [switch]$RemoveGoat, [switch]$Force, [switch]$BackupAll, [string]$SetModel)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Error 'node is required.'; exit 1 }
$nodeArgs = @("$PSScriptRoot\scripts\wolf.js", 'install')
if ($DryRun) { $nodeArgs += '--dry-run' }
if ($Force) { $nodeArgs += '--force' }
if ($BackupAll) { $nodeArgs += '--backup-all' }
if ($RemoveGoat) { $nodeArgs += '--remove-goat' }
if ($SetModel) { $nodeArgs += '--set-model'; $nodeArgs += $SetModel }
& node @nodeArgs
exit $LASTEXITCODE
