# Shared by both localized installers and uninstallers. Inspect every launch
# point before touching files, credentials, or the task scheduler.
function Test-JournalTaskAction($Action, [string]$ScriptPath) {
    $rawExe = ([string]$Action.Execute).Trim().Trim('"')
    if (!$rawExe) { return $false }
    $exe = [IO.Path]::GetFileName($rawExe)
    $arguments = ([string]$Action.Arguments).Trim()
    if ($exe -match '^pythonw?(\.exe)?$') {
        return $arguments -in @($ScriptPath, ('"' + $ScriptPath + '"'))
    }
    # Older installs used an encoded PowerShell invocation. Never evaluate
    # the decoded script or accept a mere substring (e.g. sync.py.bak).
    $flags = '(?:-(?:NoProfile|NonInteractive|NoLogo|WindowStyle\s+Hidden|ExecutionPolicy\s+Bypass)\s+)*'
    if ($exe -notmatch '^(powershell|pwsh)(\.exe)?$' -or
        $arguments -notmatch ('^' + $flags + '-EncodedCommand\s+("?)([A-Za-z0-9+/=]+)\1$')) {
        return $false
    }
    try {
        $decoded = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[2]))
        $tokens = $null
        $errors = $null
        $tree = [Management.Automation.Language.Parser]::ParseInput($decoded, [ref]$tokens, [ref]$errors)
        $statements = $tree.EndBlock.Statements
        if ($errors.Count -or $tree.ParamBlock -or $tree.BeginBlock -or $tree.ProcessBlock -or
            $tree.DynamicParamBlock -or $tree.EndBlock.Traps.Count -or
            $statements.Count -ne 1 -or $statements[0].PipelineElements.Count -ne 1) { return $false }
        $command = $statements[0].PipelineElements[0]
        $words = $command.CommandElements
        if ($words.Count -ne 2 -or $command.Redirections.Count -or
            $words[0] -isnot [Management.Automation.Language.StringConstantExpressionAst] -or
            $words[1] -isnot [Management.Automation.Language.StringConstantExpressionAst]) { return $false }
        return ([IO.Path]::GetFileName($words[0].Value) -match '^pythonw?(\.exe)?$' -and $words[1].Value -eq $ScriptPath)
    } catch { return $false }
}

function Get-JournalStartupFolder {
    return [Environment]::GetFolderPath('Startup')
}

function Get-JournalStartup {
    $root = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'CodexJournal'))
    $scriptPath = Join-Path $root 'sync.py'
    $taskName = 'CodexJournalSync'
    $task = $null
    try {
        $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction Stop
    } catch {
        if ($_.CategoryInfo.Category -ne 'ObjectNotFound' -or
            $_.Exception -is [Management.Automation.CommandNotFoundException]) { throw }
    }
    if ($task -and (@($task.Actions).Count -ne 1 -or !(Test-JournalTaskAction $task.Actions[0] $scriptPath))) {
        throw 'Cannot verify ownership of the scheduled task. No changes were made.'
    }
    $folder = Get-JournalStartupFolder
    if (!$folder) { throw 'Cannot locate the current Windows startup folder.' }
    $linkPath = Join-Path $folder 'CodexJournal.lnk'
    $link = $null
    if (Test-Path -LiteralPath $linkPath) {
        $shell = New-Object -ComObject WScript.Shell
        $link = $shell.CreateShortcut($linkPath)
        if ([string]::IsNullOrWhiteSpace($link.TargetPath) -or
            [IO.Path]::GetFileName($link.TargetPath) -notmatch '^pythonw?(\.exe)?$' -or
            ([string]$link.Arguments).Trim() -ne ('"' + $scriptPath + '" --watch')) {
            throw 'Cannot verify ownership of the startup link. No changes were made.'
        }
    }
    return [pscustomobject]@{
        Root=$root; ScriptPath=$scriptPath; Task=$task; Link=$link; LinkPath=$linkPath
        StopPath=(Join-Path $root 'stop')
    }
}

function Stop-JournalStartup($Startup) {
    if (Test-Path -LiteralPath $Startup.Root) {
        New-Item -ItemType File -Path $Startup.StopPath -Force | Out-Null
    }
    if ($Startup.Task) {
        Disable-ScheduledTask -InputObject $Startup.Task -ErrorAction Stop | Out-Null
        Stop-ScheduledTask -InputObject $Startup.Task -ErrorAction Stop
    }
    if ($Startup.Link) { Remove-Item -LiteralPath $Startup.LinkPath -ErrorAction Stop }
}
