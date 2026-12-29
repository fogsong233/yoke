param([string]$InstallDir, [switch]$PurgeData)

$ErrorActionPreference = 'Stop'
if ($InstallDir) {
    $runtime = Join-Path $InstallDir 'current\runtime'
} elseif (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'installer.mjs')) {
    $runtime = $PSScriptRoot
} else {
    $bin = Split-Path -Parent (Get-Command yoke.cmd -CommandType Application).Source
    $runtime = Join-Path (Split-Path -Parent $bin) 'current\runtime'
}
$node = Join-Path ([IO.Path]::GetTempPath()) ('yoke-remove-' + [guid]::NewGuid().ToString('N') + '.exe')
Copy-Item -LiteralPath (Join-Path $runtime 'node.exe') -Destination $node -ErrorAction Stop
try {
    $params = @('uninstall')
    if ($PurgeData) { $params += '--purge-data' }
    & $node (Join-Path $runtime 'installer.mjs') @params
    if ($LASTEXITCODE -ne 0) { throw 'Yoke uninstallation failed' }
} finally {
    Remove-Item -LiteralPath $node -Force
}
