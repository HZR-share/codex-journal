param(
    [switch]$Configured,
    [string]$SiteUrl = ''
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'windows-sync.ps1')
$startup = Get-JournalStartup
$installRoot = $startup.Root
New-Item -ItemType Directory -Path $installRoot -Force | Out-Null
$pythonPath=[IO.Path]::GetFullPath((Get-Command python -ErrorAction Stop).Source)
if ($pythonPath -like '*\WindowsApps\python.exe') {
    throw 'Python 3.10+ is required (found Microsoft Store alias, not Python). Please install Python from python.org.'
}
# Install the optional decoder into an isolated folder beside sync.py.
$probe='import importlib.util as u,sys;sys.exit(0 if u.find_spec(''zstandard'') or (sys.version_info>=(3,14) and u.find_spec(''compression.zstd'')) else 1)'
Push-Location $installRoot
try {
    & $pythonPath -c $probe
    if ($LASTEXITCODE -ne 0) {
        & $pythonPath -m pip install --disable-pip-version-check --only-binary=:all: --target $installRoot 'zstandard>=0.23,<1'
        if ($LASTEXITCODE -ne 0) { throw 'Zstandard support requires Python 3.14+ or the zstandard wheel.' }
    }
    if ((Select-String -LiteralPath (Join-Path $PSScriptRoot 'sync.py') -Pattern '^JOURNAL_ZONE = ').Line -notmatch 'Asia/(Hong_Kong|Shanghai)') {
        & $pythonPath -m pip install --disable-pip-version-check --only-binary=:all: --target $installRoot tzdata
        if ($LASTEXITCODE -ne 0) { throw 'Failed to install timezone data' }
    }
} finally { Pop-Location }
$pythonwPath=Join-Path (Split-Path $pythonPath) 'pythonw.exe'
if (!(Test-Path -LiteralPath $pythonwPath)) { $pythonwPath=$pythonPath }
$sourceScript=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'sync.py'))
if ($sourceScript -ine $startup.ScriptPath) {
    Copy-Item -LiteralPath $sourceScript -Destination $startup.ScriptPath -Force
}
if (!$Configured) {
    $SiteUrl = $SiteUrl.Trim()
    if (!$SiteUrl) {
        $SiteUrl = (Read-Host 'Enter your Codex Journal URL (e.g. https://journal.example.com)').Trim()
    }
    if (!$SiteUrl) { throw 'Site URL is required' }
    if ($SiteUrl -notmatch '^https://|^http://(127\.0\.0\.1|localhost)(:\d+)?(/|$)') {
        throw 'Site URL must start with https:// (or http://127.0.0.1 / http://localhost for local dev)'
    }
    $secureToken=Read-Host 'Paste your SYNC_API_TOKEN (optional for local dev, hidden)' -AsSecureString
    $tokenPointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
    try {
        $plainToken=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
        @{site=$SiteUrl;token=$plainToken} | ConvertTo-Json -Compress | & $pythonPath (Join-Path $installRoot 'sync.py') --configure-stdin
        if ($LASTEXITCODE -ne 0) { throw 'Credential setup failed' }
    } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer); $plainToken=$null }
}
if ($startup.Task) {
    # Keep the existing triggers when upgrading or re-enabling an installation.
    $action=New-ScheduledTaskAction -Execute $pythonwPath -Argument ('"'+$startup.ScriptPath+'"') -WorkingDirectory $installRoot
    if ($startup.Link) { Stop-JournalStartup $startup }
    else { Stop-ScheduledTask -InputObject $startup.Task -ErrorAction Stop }
    $settings=$startup.Task.Settings
    $settings.ExecutionTimeLimit='PT4M'
    $settings.Enabled=$true
    $task=Set-ScheduledTask -TaskName $startup.Task.TaskName -TaskPath $startup.Task.TaskPath -Action $action -Settings $settings -ErrorAction Stop
    Start-ScheduledTask -InputObject $task -ErrorAction Stop
    Write-Output 'Updated. Existing scheduled sync is enabled, with a four-minute execution limit.'
    return
}
$link=$startup.Link
if (!$link) {
    $shell=New-Object -ComObject WScript.Shell
    $link=$shell.CreateShortcut($startup.LinkPath)
}
$link.TargetPath=$pythonwPath
$link.Arguments='"'+(Join-Path $installRoot 'sync.py')+'" --watch'
$link.WorkingDirectory=$installRoot
$link.WindowStyle=7
$link.Description='Sync Codex Journal every five minutes while signed in'
$link.Save()
$stopPath=Join-Path $installRoot 'stop'
if (Test-Path -LiteralPath $stopPath) { Remove-Item -LiteralPath $stopPath -Force }
Start-Process -FilePath $pythonwPath -ArgumentList ('"'+(Join-Path $installRoot 'sync.py')+'" --watch') -WorkingDirectory $installRoot -WindowStyle Hidden
Write-Output 'Installed. Background sync runs every five minutes and starts on Windows login.'
