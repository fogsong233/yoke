param([string]$Source, [string]$Version, [string]$InstallDir, [string]$DataDir, [switch]$CliOnly)

& {
    $ErrorActionPreference = 'Stop'
    $origin = $Source
    if (!$origin) { $origin = $env:YOKE_RELEASES }
    if (!$origin) { $origin = '@YOKE_RELEASES@' }
    if ($origin -eq ('@YOKE_' + 'RELEASES@') -or !$origin) { $origin = $PSScriptRoot }
    if (!$origin) { throw 'Use -Source <release directory or HTTPS URL>' }
    if ($origin -match '^https://') {
        $origin = $origin.TrimEnd('/')
    } elseif ($origin -match '://') {
        throw 'Remote releases require HTTPS'
    } else {
        $origin = (Resolve-Path -LiteralPath $origin).Path
    }
    if (!$env:PROCESSOR_ARCHITEW6432 -and $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
        throw 'Yoke currently requires Windows x64'
    }
    function Copy-YokeRelease([string]$Uri, [string]$Destination) {
        if ($Uri -match '^https://') {
            & "$env:SystemRoot\System32\curl.exe" -fsSL --proto '=https' --proto-redir '=https' -o $Destination $Uri
            if ($LASTEXITCODE -ne 0) { throw 'Release download failed' }
        } else {
            Copy-Item -LiteralPath $Uri -Destination $Destination
        }
    }
    $temp = Join-Path ([IO.Path]::GetTempPath()) ('yoke-install-' + [guid]::NewGuid().ToString('N'))
    $work = (New-Item -Path $temp -ItemType Directory -ErrorAction Stop).FullName
    try {
        $root = $origin
        $requested = $Version
        $parameters = @('install', '--source', $origin)
        if ($origin -match '^https://' -or !(Test-Path -LiteralPath (Join-Path $origin 'runtime\installer.mjs') -PathType Leaf)) {
            if ($origin.EndsWith('.tar.gz')) {
                $archive = $origin
            } else {
                if (!$requested) {
                    Copy-YokeRelease "$origin/LATEST" (Join-Path $work 'version')
                    $requested = [IO.File]::ReadAllText((Join-Path $work 'version')).Trim()
                }
                if ($requested -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$') { throw 'Invalid version' }
                $flavor = if ($CliOnly) { 'cli' } else { 'desktop' }
                $archive = "$origin/yoke-$requested-win32-x64-$flavor.tar.gz"
            }
            $tar = Join-Path $work 'release.tar.gz'
            Copy-YokeRelease "$archive.sha256" (Join-Path $work 'digest')
            Copy-YokeRelease $archive $tar
            $digest = [IO.File]::ReadAllText((Join-Path $work 'digest')).Trim()
            if ($digest -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $tar -Algorithm SHA256).Hash -ne $digest) {
                throw 'Archive checksum mismatch'
            }
            $root = (New-Item -Path (Join-Path $work 'release') -ItemType Directory).FullName
            & "$env:SystemRoot\System32\tar.exe" -xzf $tar -C $root
            if ($LASTEXITCODE -ne 0) { throw 'Archive extraction failed' }
            $parameters += @('--digest', $digest)
        }
        if ($requested) { $parameters += @('--version', $requested) }
        if ($InstallDir) { $parameters += @('--install-dir', $InstallDir) }
        if ($DataDir) { $parameters += @('--data-dir', $DataDir) }
        if ($CliOnly) { $parameters += '--cli-only' }
        $nodeOptions = $env:NODE_OPTIONS
        $nodePath = $env:NODE_PATH
        try {
            $env:NODE_OPTIONS = $null
            $env:NODE_PATH = $null
            & (Join-Path $root 'runtime\node.exe') (Join-Path $root 'runtime\installer.mjs') @parameters
            if ($LASTEXITCODE -ne 0) { throw 'Yoke installation failed' }
        } finally {
            $env:NODE_OPTIONS = $nodeOptions
            $env:NODE_PATH = $nodePath
        }
    } finally {
        if ($work -eq [IO.Path]::GetFullPath($temp) -and $work.StartsWith([IO.Path]::GetFullPath([IO.Path]::GetTempPath()))) {
            Remove-Item -LiteralPath $work -Force -Recurse
        }
    }
}

# Blank separator terminates the script block when PowerShell reads stdin.
