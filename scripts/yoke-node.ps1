#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('status', 'start', 'stop', 'restart', 'logs')]
    [string] $Action,
    [string] $BaseDir
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$checkout = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $checkout 'dist\node\node.js'

function Get-ArgumentPattern([string] $Value) {
    $literal = [regex]::Escape($Value)
    if ($Value -match '\s') { return '"' + $literal + '"' }
    return '(?:"' + $literal + '"|' + $literal + ')'
}

function Get-OwnedProcess($Record) {
    $process = Get-Process -Id $Record.pid -ErrorAction SilentlyContinue
    if (-not $process) { return }
    $verified = $false
    try {
        if ($process.HasExited) { return }
        # Keep the Windows process handle open across validation and shutdown.
        $null = $process.Handle
        if ($process.HasExited) { return }
        if ($Record.startedAtTicks -and $process.StartTime.ToUniversalTime().Ticks -ne $Record.startedAtTicks) { return }
        $details = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($Record.pid)"
        if ($process.HasExited) { return }
        $commandLine = '^(?:"[^"]+"|[^"\s]+)\s+' + (Get-ArgumentPattern $Record.entry) +
            ' --yoke-node-owner=' + $Record.owner + ' ' + (Get-ArgumentPattern $config) + '\s*$'
        if (-not $details -or $details.ExecutablePath -ine $Record.executable -or
            $details.CommandLine -inotmatch $commandLine) {
            throw "PID $($Record.pid) failed command-line verification ($pidFile)."
        }
        $verified = $true
        return $process
    } finally {
        if (-not $verified) { $process.Dispose() }
    }
}

function Get-ManagedNode {
    if (-not (Test-Path -LiteralPath $pidFile -PathType Leaf)) { return }

    $record = Get-Content -LiteralPath $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $processId = 0
    if (-not [int]::TryParse([string] $record.pid, [ref] $processId) -or $processId -le 0 -or
        $record.startedAtTicks -isnot [long] -or $record.startedAtTicks -le 0 -or
        $record.owner -cnotmatch '^[0-9a-f]{32}$' -or $record.config -ine $config -or
        $record.entry -notmatch '\\dist\\node\\node\.js$') {
        throw "Invalid node PID file: $pidFile"
    }
    $record.pid = $processId
    $process = Get-OwnedProcess $record
    if ($process) { return [pscustomobject] @{ Process = $process; Record = $record } }
}

function Get-LatestNodeLog {
    if (Test-Path -LiteralPath $logDir -PathType Container) {
        Get-ChildItem -LiteralPath $logDir -Filter '*.stdout.log' -File |
            Sort-Object Name -Descending | Select-Object -First 1
    }
}

function Show-NodeStatus {
    $managed = Get-ManagedNode
    if ($managed) {
        try {
            Write-Output 'State: Running'
            Write-Output "PID: $($managed.Process.Id)"
            Write-Output "RSS (bytes): $($managed.Process.WorkingSet64)"
            Write-Output "Runtime: $($managed.Record.executable)"
            Write-Output "Entry: $($managed.Record.entry)"
        } finally {
            $managed.Process.Dispose()
        }
    } else {
        $state = if (Test-Path -LiteralPath $pidFile) { 'Stopped (stale PID file)' } else { 'Stopped' }
        Write-Output "State: $state"
        Write-Output 'PID: -'
        Write-Output 'RSS (bytes): -'
        Write-Output "Entry: $entry"
    }
    Write-Output "Config: $config"
    Write-Output "PID file: $pidFile"
    $log = Get-LatestNodeLog
    if ($log) {
        Write-Output "Log: $($log.FullName)"
        Write-Output "Error log: $($log.FullName -replace '\.stdout\.log$', '.stderr.log')"
    } else {
        Write-Output 'Log: -'
    }
}

function Resolve-NodeRuntime {
    $pixi = Join-Path $checkout '.pixi\envs\default\node.exe'
    $candidates = @($pixi) + @(Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty Source)
    $checked = @()
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        try {
            $result = & $candidate --no-warnings -p "parseInt(process.versions.node, 10) >= 26 && typeof require('node:sqlite').DatabaseSync === 'function' ? 'ok' : process.version" 2>$null
            if ($LASTEXITCODE -eq 0 -and $result -eq 'ok') { return $candidate }
            $checked += "$candidate ($result)"
        } catch {
            $checked += "$candidate (probe failed)"
        }
    }
    throw "Node.js 26+ with node:sqlite is required. Run 'pixi install' in $checkout or update PATH. Checked: $($checked -join ', ')"
}

function Start-ManagedNode([switch] $Restart) {
    $managed = Get-ManagedNode
    if ($managed) {
        $managed.Process.Dispose()
        if (-not $Restart) { return }
    }
    if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) {
        throw "Node build missing: $entry. Run npm run build:node."
    }
    if (-not (Test-Path -LiteralPath $config -PathType Leaf)) {
        throw "Configuration missing: $config"
    }

    $launcher = Join-Path $PSScriptRoot 'yoke-node-launch.mjs'
    if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
        throw "Node launcher missing: $launcher"
    }
    if ($Restart) { Stop-ManagedNode }
    $owner = [guid]::NewGuid().ToString('N')
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmss.fffffffZ', [Globalization.CultureInfo]::InvariantCulture)
    [void] [IO.Directory]::CreateDirectory($logDir)
    $log = Join-Path $logDir "$stamp-$owner"
    $receipt = Join-Path $runDir "launch-$owner.json"
    $arguments = '"{0}" "{1}" {2} "{3}" "{4}" "{5}"' -f $launcher, $entry, $owner, $config, $log, $receipt
    $tempPid = "$pidFile.tmp"
    $process = $null
    $recorded = $false
    try {
        if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile }
        # ShellExecute starts a hidden launcher without inheriting an output pipe from the caller.
        $bootstrap = Start-Process -FilePath $node -ArgumentList $arguments -WindowStyle Hidden -PassThru
        try {
            if (-not $bootstrap.WaitForExit(10000)) {
                $bootstrap.Kill()
                throw "Node launcher timed out. See $log.stderr.log and $log.stdout.log."
            }
            if ($bootstrap.ExitCode -ne 0) {
                throw "Node launcher exited with code $($bootstrap.ExitCode). See $log.stderr.log and $log.stdout.log."
            }
        } finally {
            $bootstrap.Dispose()
        }
        $launched = Get-Content -LiteralPath $receipt -Raw -Encoding UTF8 | ConvertFrom-Json
        $record = [ordered] @{
            pid = $launched.pid
            startedAtTicks = 0
            owner = $owner
            executable = $launched.executable
            entry = $entry
            config = $config
        }
        $process = Get-OwnedProcess $record
        if (-not $process -or $process.WaitForExit(500)) {
            throw "Node exited during startup. See $log.stderr.log and $log.stdout.log."
        }
        $record.startedAtTicks = $process.StartTime.ToUniversalTime().Ticks
        [IO.File]::WriteAllText($tempPid, ($record | ConvertTo-Json -Compress))
        [IO.File]::Move($tempPid, $pidFile)
        $recorded = $true
    } finally {
        if ($process) {
            try {
                if (-not $recorded -and -not $process.HasExited) {
                    try { $process.Kill() } catch { if (-not $process.HasExited) { throw } }
                    [void] $process.WaitForExit(5000)
                }
            } finally { $process.Dispose() }
        }
        if (Test-Path -LiteralPath $tempPid) { Remove-Item -LiteralPath $tempPid }
        if (Test-Path -LiteralPath $receipt) { Remove-Item -LiteralPath $receipt }
    }
}

function Stop-ManagedNode {
    $managed = Get-ManagedNode
    if ($managed) {
        $process = $managed.Process
        $stopFile = Join-Path $runDir "stop-$($managed.Record.owner)"
        try {
            [IO.File]::WriteAllText($stopFile, '')
            if (-not $process.WaitForExit(5000)) {
                Write-Warning "Graceful shutdown timed out. Terminating PID $($process.Id)."
                try { $process.Kill() } catch { if (-not $process.HasExited) { throw } }
                if (-not $process.WaitForExit(5000)) { throw "PID $($process.Id) did not exit." }
            }
            Remove-Item -LiteralPath $stopFile
        } finally {
            $process.Dispose()
        }
    }
    if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile }
}

function Watch-NodeLogs {
    $readers = @{}
    $currentLog = $null
    Write-Output "Following logs in $logDir. Press Ctrl+C to exit."
    try {
        while ($true) {
            foreach ($reader in $readers.Values) { [Console]::Write($reader.ReadToEnd()) }
            $latest = Get-LatestNodeLog
            if ($latest -and $latest.FullName -ne $currentLog) {
                foreach ($reader in $readers.Values) { $reader.Dispose() }
                $readers.Clear()
                $currentLog = $latest.FullName
                Write-Output "Log: $currentLog"
            }
            if ($currentLog) {
                foreach ($path in @($currentLog, ($currentLog -replace '\.stdout\.log$', '.stderr.log'))) {
                    if ($readers.ContainsKey($path) -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
                    $stream = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete')
                    $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8)
                    if ($stream.Length -gt 16384) {
                        $stream.Position = $stream.Length - 16384
                        [void] $reader.ReadLine()
                    }
                    $readers[$path] = $reader
                }
            }
            Start-Sleep -Milliseconds 300
        }
    } finally {
        foreach ($reader in $readers.Values) { $reader.Dispose() }
    }
}

try {
    $resolver = Join-Path $checkout 'dist\node\storage.js'
    if (-not (Test-Path -LiteralPath $resolver -PathType Leaf)) {
        throw "Storage resolver missing: $resolver. Run npm run build:node."
    }
    $node = Resolve-NodeRuntime
    $options = @()
    if ($BaseDir) {
        $options = @('--data-dir', $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BaseDir))
    }
    function Get-NodeStorage {
        Push-Location -LiteralPath $checkout
        try {
            $encoded = & $node --no-warnings $resolver @options
            if ($LASTEXITCODE -ne 0) { throw "Failed to locate the node configuration" }
            return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded)) | ConvertFrom-Json
        } finally { Pop-Location }
    }
    $storage = Get-NodeStorage
    $config = $storage.configPath
    $runDir = $storage.nodeDir
    $logDir = Join-Path $runDir 'logs'
    $pidFile = Join-Path $runDir 'node.pid'
    if ($Action -eq 'logs') {
        Watch-NodeLogs
    } elseif ($Action -eq 'status' -and -not (Test-Path -LiteralPath $runDir -PathType Container)) {
        Show-NodeStatus
    } else {
        [void] [IO.Directory]::CreateDirectory($storage.dataDir)
        $guard = [IO.File]::Open($storage.managerLock, 'OpenOrCreate', 'Write', 'None')
        try {
            $current = Get-NodeStorage
            if ($current.dataDir -ne $storage.dataDir) { throw 'The Yoke data directory changed. Run the command again.' }
            $config = $current.configPath
            $runDir = $current.nodeDir
            $logDir = Join-Path $runDir 'logs'
            $pidFile = Join-Path $runDir 'node.pid'
            [void] [IO.Directory]::CreateDirectory($runDir)
            if ($Action -eq 'stop') { Stop-ManagedNode }
            if ($Action -in @('start', 'restart')) { Start-ManagedNode -Restart:($Action -eq 'restart') }
            Show-NodeStatus
        } finally {
            $guard.Dispose()
        }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
