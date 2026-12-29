#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('Yoke manager test ' + [guid]::NewGuid().ToString('N'))
$checkout = Join-Path $sandbox 'fake checkout'
$base = Join-Path $sandbox 'fake data'
$bin = Join-Path $checkout 'scripts'
$entry = Join-Path $checkout 'dist\node\node.js'
$manager = Join-Path $bin 'yoke-node.cmd'
$pidFile = Join-Path $base '.agent-team\yoke-node\node.pid'
$tailOutput = Join-Path $sandbox 'tail.log'
$tail = $null
$originalPath = $env:PATH
$runtime = Join-Path (Split-Path -Parent $PSScriptRoot) '.pixi\envs\default\node.exe'
if (-not (Test-Path -LiteralPath $runtime -PathType Leaf)) {
    $runtime = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
}

function Assert-True([bool] $Condition, [string] $Message) {
    if (-not $Condition) { throw $Message }
}

function Invoke-Manager([string] $Action, [int] $ExpectedExit = 0) {
    $ErrorActionPreference = 'Continue'
    $lines = & $manager $Action -BaseDir $base 2>&1
    Assert-True ($LASTEXITCODE -eq $ExpectedExit) "$Action exited with $($LASTEXITCODE): $lines"
    return $lines -join [Environment]::NewLine
}

function Wait-ForLog([string] $Text) {
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    do {
        if ((Get-Content -LiteralPath $tailOutput -Raw -Encoding UTF8) -like "*$Text*") { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Log follower did not print '$Text'"
}

try {
    foreach ($folder in @($bin, $base, (Split-Path -Parent $entry))) {
        [void] [IO.Directory]::CreateDirectory($folder)
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'yoke-node.cmd') -Destination $bin
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'yoke-node.ps1') -Destination $bin
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'yoke-node-launch.mjs') -Destination $bin
    $resolver = Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\node\storage.js'
    Copy-Item -LiteralPath $resolver -Destination (Split-Path -Parent $entry)
    $fixture = @'
const { appendFileSync, existsSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const child = execFileSync("node.exe", ["-p", "process.execPath"], { encoding: "utf8", windowsHide: true });
if (typeof DatabaseSync !== "function" || child.trim().toLowerCase() !== process.execPath.toLowerCase()) process.exit(4);
const base = process.env.AGENT_TEAM_BASE_DIR;
const config = join(base, "config.toml");
const id = process.argv[2].split("=")[1];
if (process.cwd() !== base || process.argv[3] !== config || !existsSync(config)) process.exit(2);
const stop = join(base, ".agent-team", "yoke-node", "stop-" + id);
let live = false;
console.log("stdout: " + process.pid);
console.error("stderr: " + process.pid);
setInterval(() => {
  if (!live && existsSync(join(base, "live-log"))) {
    live = true;
    console.log("live: " + process.pid);
  }
  if (existsSync(stop)) {
    appendFileSync(join(base, "stopped.txt"), process.pid + "\n");
    process.exit(0);
  }
}, 50);
// Retire orphan fixtures without expiring a live test on slow Windows hosts.
setInterval(() => {
  try { process.kill(__TEST_PID__, 0); }
  catch { process.exit(3); }
}, 1000).unref();
'@
    [IO.File]::WriteAllText($entry, $fixture.Replace('__TEST_PID__', [string] $PID))
    $config = Join-Path $base 'config.toml'
    [IO.File]::WriteAllText($config, '# Isolated test config')

    Assert-True ((Invoke-Manager status) -match 'State: Stopped') 'Fresh status must report Stopped'
    Assert-True (-not (Test-Path -LiteralPath $pidFile)) 'Status created a PID file'

    $env:PATH = "$(Split-Path -Parent $runtime);$originalPath"
    $started = Invoke-Manager start
    $recordText = Get-Content -LiteralPath $pidFile -Raw
    $record = $recordText | ConvertFrom-Json
    Assert-True ($started.Contains("PID: $($record.pid)")) 'Status did not report the exact PID'
    Assert-True ($started -match 'RSS \(bytes\): [1-9][0-9]+') 'Status did not report RSS'
    Assert-True ($started.Contains("Entry: $entry")) 'Status did not report the entry path'
    Assert-True ($started.Contains("Runtime: $runtime")) 'Missing Pixi runtime did not fall back to PATH'
    Assert-True ($started.Contains("Config: $config")) 'Status did not report the config path'
    Assert-True ($started -match 'Log: .+\.stdout\.log') 'Status did not report the log path'
    Assert-True ((Invoke-Manager start).Contains("PID: $($record.pid)")) 'Start launched a second node'

    try {
        $record.startedAtTicks -= 10000000
        [IO.File]::WriteAllText($pidFile, ($record | ConvertTo-Json -Compress))
        Assert-True ((Invoke-Manager status).Contains('stale PID file')) 'A reused PID was treated as owned'

        $record = $recordText | ConvertFrom-Json
        $record.owner = [guid]::NewGuid().ToString('N')
        [IO.File]::WriteAllText($pidFile, ($record | ConvertTo-Json -Compress))
        $failure = Invoke-Manager stop 1
        Assert-True ($failure.Contains('failed command-line verification')) 'Stop accepted a different command line'
    } finally {
        [IO.File]::WriteAllText($pidFile, $recordText)
    }
    Assert-True ((Invoke-Manager status).Contains("PID: $($record.pid)")) 'Rejected stop affected the fixture'
    try {
        $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
        $failure = Invoke-Manager restart 1
        Assert-True ($failure.Contains('Node.js 26+ with node:sqlite')) 'Missing runtime did not explain the requirement'
        Assert-True ((Get-Process -Id $record.pid).Id -eq $record.pid) 'Runtime check stopped the existing node'
    } finally {
        $env:PATH = $originalPath
    }
    Assert-True ((Invoke-Manager status).Contains("PID: $($record.pid)")) 'Runtime check stopped the existing node'
    $heldConfig = Join-Path $base 'config.held'
    [IO.File]::Move($config, $heldConfig)
    try {
        Assert-True ((Invoke-Manager restart 1).Contains('Configuration missing')) 'Restart accepted a missing config'
        Assert-True ((Invoke-Manager status).Contains("PID: $($record.pid)")) 'Failed restart stopped the existing node'
    } finally {
        [IO.File]::Move($heldConfig, $config)
    }

    $tailArguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" logs -BaseDir "{1}"' -f
        (Join-Path $bin 'yoke-node.ps1'), $base
    $tailLaunch = @{
        FilePath = Join-Path $PSHOME 'powershell.exe'
        ArgumentList = $tailArguments
        WindowStyle = 'Hidden'
        RedirectStandardOutput = $tailOutput
        PassThru = $true
    }
    $tail = Start-Process @tailLaunch
    # Time log delivery from the follower's startup banner, not PowerShell process creation.
    $readyBy = [DateTime]::UtcNow.AddMinutes(2)
    while (-not (Select-String -LiteralPath $tailOutput -Pattern '^Following logs in ' -Quiet)) {
        if ($tail.HasExited) { throw "Log follower exited during startup: $($tail.ExitCode)" }
        if ([DateTime]::UtcNow -gt $readyBy) { throw 'Log follower did not start' }
        Start-Sleep -Milliseconds 100
    }
    Wait-ForLog "stdout: $($record.pid)"
    Wait-ForLog "stderr: $($record.pid)"
    [IO.File]::WriteAllText((Join-Path $base 'live-log'), '')
    Wait-ForLog "live: $($record.pid)"

    $pixi = Join-Path $checkout '.pixi\envs\default\node.exe'
    [void] [IO.Directory]::CreateDirectory((Split-Path -Parent $pixi))
    Copy-Item -LiteralPath $runtime -Destination $pixi
    $restarted = Invoke-Manager restart
    Assert-True ($restarted.Contains("Runtime: $pixi")) 'Restart did not prefer the checkout Pixi runtime'
    $replacement = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
    Assert-True ($replacement.owner -ne $record.owner) 'Restart reused an owner marker'
    $shutdown = Join-Path $base 'stopped.txt'
    Assert-True ((Get-Content -LiteralPath $shutdown) -contains [string] $record.pid) 'Restart skipped graceful shutdown'
    Wait-ForLog "stdout: $($replacement.pid)"
    Wait-ForLog "stderr: $($replacement.pid)"

    Assert-True ((Invoke-Manager stop).Contains('State: Stopped')) 'Stop did not report Stopped'
    Assert-True ((Get-Content -LiteralPath $shutdown) -contains [string] $replacement.pid) 'Stop skipped graceful shutdown'
    Assert-True (-not (Test-Path -LiteralPath $pidFile)) 'Stop left a PID file'
    Assert-True ((Invoke-Manager stop).Contains('State: Stopped')) 'Stop was not idempotent'
    Assert-True ((Get-Content -LiteralPath $config -Raw) -eq '# Isolated test config') 'The manager altered its config'
    [IO.File]::WriteAllText($config, "[storage]`ndata_dir = '../heavy data'")
    $expected = Join-Path $sandbox 'heavy data\.agent-team\yoke-node\node.pid'
    Assert-True ((Invoke-Manager status).Contains("PID file: $expected")) 'Manager ignored the configured data directory'
    Write-Output 'Yoke node manager lifecycle, ownership checks and rolling log follower passed.'
} finally {
    $env:PATH = $originalPath
    if ($tail) {
        if (-not $tail.HasExited) {
            $tail.Kill()
            [void] $tail.WaitForExit(5000)
        }
        $tail.Dispose()
    }
    if (Test-Path -LiteralPath $pidFile -PathType Leaf) { $null = Invoke-Manager stop }
    if (Test-Path -LiteralPath $sandbox -PathType Container) {
        $target = Get-Item -LiteralPath $sandbox
        if ($target.FullName -eq [IO.Path]::GetFullPath($sandbox) -and
            -not ($target.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Remove-Item -LiteralPath $target.FullName -Recurse -Force
        }
    }
}
