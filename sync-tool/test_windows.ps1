# Run in a fresh powershell.exe -NoProfile -NonInteractive process.
# All launch points, task operations and Python calls are confined to fixtures.
param([Parameter(Mandatory=$true)][string]$Sandbox)
$ErrorActionPreference = 'Stop'
function Assert-JournalTest($Value, $Message) {
    if (!$Value) { throw $Message }
}

$base = (New-Item -ItemType Directory -Path (Join-Path $Sandbox ('journal-' + [guid]::NewGuid().ToString('N').Substring(0,8)))).FullName
$package = (New-Item -ItemType Directory -Path (Join-Path $base 'package')).FullName
$startupDir = (New-Item -ItemType Directory -Path (Join-Path $base 'startup')).FullName
$env:LOCALAPPDATA = (New-Item -ItemType Directory -Path (Join-Path $base 'local data')).FullName
$root = Join-Path $env:LOCALAPPDATA 'CodexJournal'
$scriptPath = Join-Path $root 'sync.py'
$stop = Join-Path $root 'stop'
$linkPath = Join-Path $startupDir 'CodexJournal.lnk'
$install = Join-Path $package 'install.ps1'
$uninstall = Join-Path $package 'uninstall.ps1'
$helper = Join-Path $package 'windows-sync.ps1'
$fixture = @{
    Task=$null; Denied=$false; Calls=[Collections.Generic.List[string]]::new()
    Python=(Join-Path $base 'python.exe'); Pythonw=(Join-Path $base 'pythonw.exe')
}

# Redirect only the startup directory in a temporary copy. Use genuine
# WScript.Shell shortcuts so quoting and round-trips are checked on Windows.
$source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-sync.ps1'))
$lookup = "[Environment]::GetFolderPath('Startup')"
Assert-JournalTest ($source.Contains($lookup)) 'Unexpected startup lookup'
[IO.File]::WriteAllText($helper, $source.Replace($lookup, '$startupDir'))
. $helper
Assert-JournalTest ((Get-JournalStartupFolder) -eq $startupDir) 'Startup directory not isolated'
foreach ($file in @('install.ps1','uninstall.ps1')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $package
}
[IO.File]::WriteAllText((Join-Path $package 'sync.py'), 'fixture')
[IO.File]::WriteAllText($fixture.Pythonw, '')

function Get-Command {
    [CmdletBinding()]param([string]$Name)
    Assert-JournalTest ($Name -eq 'python') 'Unexpected executable lookup'
    return [pscustomobject]@{ Source=$fixture.Python }
}
function Read-Host { throw 'Unexpected credential prompt' }
function python {
    Assert-JournalTest ($args.Count -eq 2 -and ($args[0] -eq $scriptPath -or $args[0] -eq (Join-Path $package 'sync.py')) -and $args[1] -eq '--remove-credential') 'Unexpected Python invocation'
    $fixture.Calls.Add('remove:' + [IO.Path]::GetFileName((Split-Path $args[0])))
    $global:LASTEXITCODE = 0
}
function Get-ScheduledTask {
    [CmdletBinding()]param($TaskName, $TaskPath)
    Assert-JournalTest ($TaskName -eq 'CodexJournalSync' -and $TaskPath -eq '\') 'Unexpected task lookup'
    if ($fixture.Denied) { throw 'Access denied' }
    if (!$fixture.Task) { Write-Error 'Missing fixture' -Category ObjectNotFound }
    return $fixture.Task
}
function Disable-ScheduledTask {
    [CmdletBinding()]param($InputObject)
    Assert-JournalTest ($InputObject -eq $fixture.Task) 'Wrong task disabled'
    $InputObject.Settings.Enabled = $false
    $fixture.Calls.Add('disable')
}
function Stop-ScheduledTask {
    [CmdletBinding()]param($InputObject)
    Assert-JournalTest ($InputObject -eq $fixture.Task) 'Wrong task stopped'
    $fixture.Calls.Add('stop')
}
function Start-ScheduledTask {
    [CmdletBinding()]param($InputObject)
    Assert-JournalTest ($InputObject -eq $fixture.Task -and $InputObject.Settings.Enabled) 'Wrong task started'
    $fixture.Calls.Add('start')
}
function New-ScheduledTaskAction {
    [CmdletBinding()]param($Execute,$Argument,$WorkingDirectory)
    Assert-JournalTest ($Execute -eq $fixture.Pythonw -and $Argument -eq ('"' + $scriptPath + '"') -and $WorkingDirectory -eq $root) 'Unexpected scheduled action'
    return [pscustomobject]@{ Execute=$Execute; Arguments=$Argument }
}
function Set-ScheduledTask {
    [CmdletBinding()]param($TaskName,$TaskPath,$Action,$Settings)
    Assert-JournalTest ($TaskName -eq $fixture.Task.TaskName -and $TaskPath -eq '\') 'Wrong task updated'
    $fixture.Task.Settings = $Settings
    $fixture.Task.Actions = @($Action)
    $fixture.Calls.Add('set')
    return $fixture.Task
}
function Start-Process {
    [CmdletBinding()]param($FilePath,$ArgumentList,$WorkingDirectory,$WindowStyle)
    Assert-JournalTest ($WindowStyle -eq 'Hidden' -and $FilePath -eq $fixture.Pythonw -and $WorkingDirectory -eq $root) 'Incorrect background launcher'
    Assert-JournalTest ($ArgumentList -eq ('"' + $scriptPath + '" --watch')) 'Incorrect watcher arguments'
    $fixture.Calls.Add('watch')
}
function Assert-JournalCalls([string]$Expected) {
    $actual = $fixture.Calls -join ','
    Assert-JournalTest ($actual -eq $Expected) "Expected [$Expected], got [$actual]"
    $fixture.Calls.Clear()
}
function New-JournalEncodedAction([string]$Text) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Text))
    return [pscustomobject]@{ Execute='powershell.exe'; Arguments="-NoProfile -EncodedCommand $encoded" }
}

& $install -Configured | Out-Null
Assert-JournalCalls 'watch'
Assert-JournalTest ([IO.File]::ReadAllText($scriptPath) -eq 'fixture') 'Install copy missing'
$link = (Get-JournalStartup).Link
Assert-JournalTest ($link.TargetPath -eq $fixture.Pythonw -and $link.WorkingDirectory -eq $root) 'Invalid shortcut'
$config = Join-Path $root 'config.json'
[IO.File]::WriteAllText($config, '{"keep":true}')
& $uninstall | Out-Null
Assert-JournalCalls ''
Assert-JournalTest ((Test-Path -LiteralPath $stop) -and !(Test-Path -LiteralPath $linkPath)) 'Watcher was not stopped'
Assert-JournalTest ([IO.File]::ReadAllText($config) -eq '{"keep":true}') 'Config changed'
& $install -Configured | Out-Null
Assert-JournalCalls 'watch'
Assert-JournalTest (!(Test-Path -LiteralPath $stop)) 'Stale stop marker'

$legacy = "& '$($fixture.Pythonw)' '$scriptPath'"
$action = New-JournalEncodedAction $legacy
Assert-JournalTest (Test-JournalTaskAction $action $scriptPath) 'Legacy task rejected'
$other = New-JournalEncodedAction $legacy
$other.Arguments = '-File other.ps1 ' + $other.Arguments
Assert-JournalTest (!(Test-JournalTaskAction $other $scriptPath)) 'Foreign PowerShell launcher accepted'
foreach ($bad in @("$legacy; Write-Output extra", "$legacy --watch", "$legacy > file", $legacy.Replace('sync.py','sync.py.bak'))) {
    Assert-JournalTest (!(Test-JournalTaskAction (New-JournalEncodedAction $bad) $scriptPath)) 'Unrelated legacy action accepted'
}
$fixture.Task = [pscustomobject]@{
    TaskName='CodexJournalSync'; TaskPath='\'; Actions=@($action)
    Settings=[pscustomobject]@{ Enabled=$true; ExecutionTimeLimit='PT1H' }
}
& $install -Configured | Out-Null
Assert-JournalCalls 'disable,stop,set,start'
Assert-JournalTest (!(Test-Path -LiteralPath $linkPath) -and (Test-Path -LiteralPath $stop)) 'Dual launch points remain'
Assert-JournalTest ($fixture.Task.Settings.ExecutionTimeLimit -eq 'PT4M') 'Unexpected execution limit'
& $uninstall -RemoveCredential | Out-Null
Assert-JournalCalls 'disable,stop,remove:CodexJournal'
Assert-JournalTest (!$fixture.Task.Settings.Enabled) 'Task still enabled'
# If installed sync.py was already deleted, uninstall -RemoveCredential falls back to package sync.py.
Remove-Item -LiteralPath $scriptPath
& $uninstall -RemoveCredential | Out-Null
Assert-JournalCalls 'disable,stop,remove:package'
& $install -Configured | Out-Null
Assert-JournalCalls 'stop,set,start'
Assert-JournalTest ($fixture.Task.Settings.Enabled -and !(Test-Path -LiteralPath $linkPath)) 'Task not restored'
Assert-JournalTest (!(Test-JournalTaskAction ([pscustomobject]@{ Execute=''; Arguments=$scriptPath }) $scriptPath)) 'Empty execute accepted'

Remove-Item -LiteralPath $stop
[IO.File]::WriteAllText($scriptPath, 'untouched')
function Assert-JournalRefused([string]$Reason) {
    foreach ($command in @($install,$uninstall)) {
        $message = ''
        try {
            if ($command -eq $install) { & $command | Out-Null }
            else { & $command -RemoveCredential | Out-Null }
        } catch { $message = $_.Exception.Message }
        Assert-JournalTest ($message -like "*$Reason*") "Expected refusal for [$Reason], got [$message]"
        Assert-JournalCalls ''
        Assert-JournalTest (!(Test-Path -LiteralPath $stop) -and [IO.File]::ReadAllText($scriptPath) -eq 'untouched') 'Preflight modified files'
    }
}
$fixture.Denied = $true
Assert-JournalRefused 'Access denied'
$fixture.Denied = $false
$fixture.Task.Actions = @($action,$action)
Assert-JournalRefused 'scheduled task'
$fixture.Task.Actions = @([pscustomobject]@{ Execute='python.exe'; Arguments=($scriptPath + '.bak') })
Assert-JournalRefused 'scheduled task'
$fixture.Task.Actions = @($action)
$link.Arguments = '"foreign.py" --watch'
$link.Save()
Assert-JournalRefused 'startup link'
Assert-JournalTest (Test-Path -LiteralPath $linkPath) 'Unrelated link removed'
$link.Arguments = '"' + $scriptPath + '" --watch'
$link.Save()
$savedPython = $fixture.Python
$fixture.Python = 'C:\Users\demo\AppData\Local\Microsoft\WindowsApps\python.exe'
$stubErr = ''
try { & $install -Configured | Out-Null } catch { $stubErr = $_.Exception.Message }
$fixture.Python = $savedPython
Assert-JournalTest ($stubErr -like '*Microsoft Store*') "Expected WindowsApps stub refusal, got [$stubErr]"
Write-Output "Windows $($PSVersionTable.PSVersion) isolated install/uninstall checks passed"
