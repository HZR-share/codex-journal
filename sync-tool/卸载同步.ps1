param([switch]$RemoveCredential)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'windows-sync.ps1')
$startup=Get-JournalStartup
Stop-JournalStartup $startup
if ($RemoveCredential) {
    $script = if (Test-Path -LiteralPath $startup.ScriptPath) { $startup.ScriptPath } else { Join-Path $PSScriptRoot 'sync.py' }
    & python $script --remove-credential
    if ($LASTEXITCODE -ne 0) { throw 'Automatic sync disabled. Credential removal failed.' }
}
Write-Output 'Automatic sync disabled. A running watcher will exit after its current pass. Journal data and local logs are preserved.'
