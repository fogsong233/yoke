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
    function Copy-YokeRelease([string]$Uri, [string]$Destination, [switch]$Archive) {
        if ($Uri -match '^https://') {
            $progress = if ($Archive -and ![Console]::IsErrorRedirected) { '--progress-bar' } else { '--silent' }
            & "$env:SystemRoot\System32\curl.exe" --fail --show-error --location $progress --proto '=https' --proto-redir '=https' -o $Destination $Uri
            if ($LASTEXITCODE -ne 0) { throw 'Release download failed' }
        } else {
            Copy-Item -LiteralPath $Uri -Destination $Destination
        }
    }
    $work = $null
    $expanded = $null
    $nodeOptions = $env:NODE_OPTIONS
    $nodePath = $env:NODE_PATH
    $staging = $env:YOKE_INSTALL_STAGING
    try {
        $env:NODE_OPTIONS = $null
        $env:NODE_PATH = $null
        $root = $origin
        $requested = $Version
        $parameters = @('install', '--source', $origin)
        if ($origin -match '^https://' -or !(Test-Path -LiteralPath (Join-Path $origin 'runtime\installer.mjs') -PathType Leaf) -or
            ($requested -and (Test-Path -LiteralPath (Join-Path $origin 'LATEST') -PathType Leaf))) {
            $target = if ($InstallDir) { $InstallDir } else { Join-Path $env:LOCALAPPDATA 'Programs\Yoke' }
            if ($target -notmatch '^[A-Za-z]:[/\\]' -or $target -match '[;\r\n]') { throw 'Choose an absolute local installation directory' }
            $target = [IO.Path]::GetFullPath($target)
            while (![IO.Directory]::Exists($target)) {
                $target = [IO.Path]::GetDirectoryName($target)
                if (!$target) { throw 'Installation drive is unavailable' }
            }
            $scratch = '.yoke-install-' + [guid]::NewGuid().ToString('N')
            try {
                $work = [IO.Directory]::CreateDirectory((Join-Path $target $scratch)).FullName
            } catch {
                $work = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) $scratch)).FullName
            }
            [Console]::Error.WriteLine('Yoke: Resolving release')
            if ($origin.EndsWith('.tar.gz')) {
                $archive = $origin
            } else {
                if (!$requested) {
                    Copy-YokeRelease "$origin/LATEST" (Join-Path $work 'version')
                    $requested = [IO.File]::ReadAllText((Join-Path $work 'version')).Trim()
                }
                if ($requested -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$') { throw 'Invalid version' }
                $flavor = if ($CliOnly) { 'cli' } else { 'desktop' }
                $archive = "$origin/yoke-$requested-win32-x64-$flavor.tar.gz"
            }
            $tar = Join-Path $work 'release.tar.gz'
            Copy-YokeRelease "$archive.sha256" (Join-Path $work 'digest')
            [Console]::Error.WriteLine("Yoke: Downloading $([IO.Path]::GetFileName($archive))")
            Copy-YokeRelease $archive $tar -Archive
            [Console]::Error.WriteLine('Yoke: Verifying SHA-256')
            $digest = [IO.File]::ReadAllText((Join-Path $work 'digest')).Trim()
            $sha256 = [Security.Cryptography.SHA256]::Create()
            $stream = [IO.File]::OpenRead($tar)
            try {
                $actual = [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
            } finally {
                $stream.Dispose()
                $sha256.Dispose()
            }
            if ($digest -cnotmatch '^[a-f0-9]{64}$' -or $actual -cne $digest) {
                throw 'Archive checksum mismatch'
            }
            $destination = $work
            if (!$InstallDir -and ($DataDir -or (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Yoke\bootstrap.toml') -PathType Leaf))) {
                try {
                    $probe = [IO.Directory]::CreateDirectory((Join-Path $work 'probe')).FullName
                    & "$env:SystemRoot\System32\tar.exe" -xqf $tar -C $probe runtime/node.exe runtime/installer.mjs runtime/cli.cjs 2>$null
                    if ($LASTEXITCODE -eq 0) {
                        $probeArgs = @('staging-root')
                        if ($DataDir) { $probeArgs += @('--data-dir', $DataDir) }
                        $resolved = & (Join-Path $probe 'runtime\node.exe') (Join-Path $probe 'runtime\installer.mjs') @probeArgs 2>$null
                        if ($LASTEXITCODE -eq 0 -and $resolved -match '^[A-Za-z]:[/\\]') {
                            while ($resolved -and ![IO.Directory]::Exists($resolved)) {
                                $resolved = [IO.Path]::GetDirectoryName($resolved)
                            }
                            if ($resolved -and $resolved -ne $target) {
                                $expanded = [IO.Directory]::CreateDirectory((Join-Path $resolved $scratch)).FullName
                                $destination = $expanded
                            }
                        }
                    }
                } catch {
                    # Releases created before staging-root can still use the original scratch directory.
                    $destination = $work
                }
            }
            $root = [IO.Directory]::CreateDirectory((Join-Path $destination 'release')).FullName
            [Console]::Error.WriteLine("Yoke: Extracting to $root")
            & "$env:SystemRoot\System32\tar.exe" -xzf $tar -C $root
            if ($LASTEXITCODE -ne 0) { throw 'Archive extraction failed' }
            $parameters += @('--digest', $digest)
        }
        if ($requested) { $parameters += @('--version', $requested) }
        if ($InstallDir) { $parameters += @('--install-dir', $InstallDir) }
        if ($DataDir) { $parameters += @('--data-dir', $DataDir) }
        if ($CliOnly) { $parameters += '--cli-only' }
        $env:YOKE_INSTALL_STAGING = if ($work) { $root } else { $null }
        [Console]::Error.WriteLine('Yoke: Installing')
        & (Join-Path $root 'runtime\node.exe') (Join-Path $root 'runtime\installer.mjs') @parameters
        if ($LASTEXITCODE -ne 0) { throw 'Yoke installation failed' }
    } finally {
        $env:NODE_OPTIONS = $nodeOptions
        $env:NODE_PATH = $nodePath
        $env:YOKE_INSTALL_STAGING = $staging
        foreach ($directory in @($expanded, $work)) {
            if ($directory -and [IO.Path]::IsPathRooted($directory) -and [IO.Path]::GetFileName($directory) -ceq $scratch) {
                Remove-Item -LiteralPath $directory -Force -Recurse
            }
        }
    }
}

# Blank separator terminates the script block when PowerShell reads stdin.
