import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { expect } from "vitest";

export function expose(file: string): void {
  if (process.platform === "win32") {
    execFileSync("icacls.exe", [file, "/grant", "*S-1-1-0:R"], { windowsHide: true });
  } else fs.chmodSync(file, 0o664);
}

export function expectPrivate(...files: string[]): void {
  if (process.platform !== "win32") {
    for (const file of files) expect(fs.statSync(file).mode & 0o777, file).toBe(0o600);
    return;
  }
  const env: NodeJS.ProcessEnv = { ...process.env, ACL_FILES: JSON.stringify(files) };
  // PowerShell 7 (pwsh) exports a PSModulePath incompatible with Windows PowerShell 5.1.
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "psmodulepath") delete env[key];
  }
  const result = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
    $ErrorActionPreference = "Stop"
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach ($file in ($env:ACL_FILES | ConvertFrom-Json)) {
      $acl = Get-Acl -LiteralPath $file
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $user -or
          $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl') {
        throw "$file $($acl.Sddl)"
      }
      Write-Output 'private'
    }`,
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      env,
    },
  );
  expect(result.trim().split(/\r?\n/)).toEqual(files.map(() => "private"));
}
