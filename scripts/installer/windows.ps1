param(
    [Parameter(Mandatory)][ValidateSet('Switch', 'AddPath', 'RemovePath','Shortcut','RemoveShortcut','RemoveAutostart')][string]$Action,
    [Parameter(Mandatory)][string]$Path,
    [string]$Target
)
$ErrorActionPreference = 'Stop'

if ($Action -eq 'Switch') {
    # Repoint the existing junction in a single NTFS operation, without a missing-current window.
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class YokeJunction {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
        uint mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(SafeFileHandle handle, uint code, byte[] input, int size,
        IntPtr output, int capacity, out uint bytes, IntPtr overlapped);
    public static void Switch(string path, string target) {
        byte[] nt = Encoding.Unicode.GetBytes(@"\??\" + target);
        byte[] display = Encoding.Unicode.GetBytes(target);
        byte[] data = new byte[20 + nt.Length + display.Length];
        if (data.Length > 16384) throw new ArgumentOutOfRangeException("target");
        BitConverter.GetBytes(0xA0000003U).CopyTo(data, 0);
        BitConverter.GetBytes((ushort)(data.Length - 8)).CopyTo(data, 4);
        BitConverter.GetBytes((ushort)nt.Length).CopyTo(data, 10);
        BitConverter.GetBytes((ushort)(nt.Length + 2)).CopyTo(data, 12);
        BitConverter.GetBytes((ushort)display.Length).CopyTo(data, 14);
        nt.CopyTo(data, 16);
        display.CopyTo(data, 18 + nt.Length);
        using (var handle = CreateFile(path, 0x40000000, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            uint count;
            if (!DeviceIoControl(handle, 0x900A4, data, data.Length, IntPtr.Zero, 0, out count, IntPtr.Zero))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
'@
    [YokeJunction]::Switch($Path, $Target)
    return
}

$mock = $env:YOKE_INSTALL_PROFILE
if ($Action -eq 'RemoveAutostart') {
    if (![IO.Path]::IsPathRooted($Path) -or $Path -match '["\r\n]') { throw 'Invalid startup executable path' }
    $command = '"' + $Path + '" --background'
    $ordinal = [StringComparison]::Ordinal
    if ($mock) {
        $runFile = Join-Path $mock 'YokeDesktop.Run'
        $ownerFile = Join-Path $mock 'YokeDesktop.Owner'
        if ((Test-Path -LiteralPath $runFile -PathType Leaf) -and
            (Test-Path -LiteralPath $ownerFile -PathType Leaf) -and
            [string]::Equals([IO.File]::ReadAllText($runFile), $command, $ordinal) -and
            [string]::Equals([IO.File]::ReadAllText($ownerFile), $command, $ordinal)) {
            Remove-Item -LiteralPath $runFile, $ownerFile
        }
        return
    }
    $run = $owner = $null
    try {
        $run = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run', $true)
        $owner = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Yoke\Desktop', $true)
        $plain = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames
        if ($run -and $owner -and
            [string]::Equals($run.GetValue('YokeDesktop', $null, $plain), $command, $ordinal) -and
            [string]::Equals($owner.GetValue('AutostartCommand', $null, $plain), $command, $ordinal) -and
            $run.GetValueKind('YokeDesktop') -eq [Microsoft.Win32.RegistryValueKind]::String -and
            $owner.GetValueKind('AutostartCommand') -eq [Microsoft.Win32.RegistryValueKind]::String) {
            $run.DeleteValue('YokeDesktop', $false)
            $owner.DeleteValue('AutostartCommand', $false)
        }
    } finally {
        if ($run) { $run.Close() }
        if ($owner) { $owner.Close() }
    }
    return
}
if ($Action -in @('Shortcut','RemoveShortcut')) {
    $programs = if ($mock) { $mock } else { [Environment]::GetFolderPath('Programs') }
    $link = Join-Path $programs 'Yoke Desktop (portable).lnk'
    if ($mock) {
        if ($Action -eq 'Shortcut') {
            [IO.File]::WriteAllText($link, $Path)
        } elseif (Test-Path -LiteralPath $link) {
            Remove-Item -LiteralPath $link
        }
        return
    }
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($link)
    if ((Test-Path -LiteralPath $link) -and $shortcut.TargetPath -ne $Path) { return }
    if ($Action -eq 'Shortcut') {
        $shortcut.TargetPath = $Path
        $shortcut.WorkingDirectory = Split-Path -Parent $Path
        $shortcut.Save()
    } elseif (Test-Path -LiteralPath $link) {
        Remove-Item -LiteralPath $link
    }
    return
}
$key = $null
try {
    if ($mock) {
        $file = Join-Path (Resolve-Path -LiteralPath $mock).Path 'UserPath'
        $old = if (Test-Path -LiteralPath $file) { [IO.File]::ReadAllText($file) } else { '' }
    } else {
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        $old = $key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    }
    $parts = @($old -split ';' | Where-Object { $_ -ne '' })
    $present = @($parts | Where-Object { $_.Trim().Trim('"').TrimEnd('\') -eq $Path })
    if ($Action -eq 'AddPath') {
        if ($present.Count) { @{changed=$false} | ConvertTo-Json -Compress; return }
        $next = ($parts + $Path) -join ';'
    } else {
        if (!$present.Count) { @{changed=$false} | ConvertTo-Json -Compress; return }
        $next = ($parts | Where-Object { $_.Trim().Trim('"').TrimEnd('\') -ne $Path }) -join ';'
    }
    if ($mock) {
        [IO.File]::WriteAllText($file, $next)
    } else {
        $kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
        $key.SetValue('Path', $next, $kind)
        Add-Type -Namespace Yoke -Name EnvironmentNotice -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
public static extern System.IntPtr SendMessageTimeout(System.IntPtr window, uint message, System.IntPtr wparam,
    string lparam, uint flags, uint timeout, out System.IntPtr result);
'@
        $result = [IntPtr]::Zero
        [void][Yoke.EnvironmentNotice]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [IntPtr]::Zero, 'Environment', 2, 3000, [ref]$result)
    }
    @{changed=$true} | ConvertTo-Json -Compress
} finally {
    if ($key) { $key.Close() }
}
