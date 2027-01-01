# Who runs as an administrator: one line for each process with this name, "<id> <name> admin|person from <parent>". Only reads; for CI machines.
# Helper processes of Chromium are left out.
param([Parameter(Mandatory)][string]$Name)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class Rights {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int id);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, int access, out IntPtr token);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  // A group that is there only to refuse something does not count, as for Windows itself.
  public static bool Admin(int id) {
    var process = OpenProcess(0x1000, false, id);
    if (process == IntPtr.Zero) throw new Win32Exception();
    try {
      IntPtr token;
      if (!OpenProcessToken(process, 0x0002 | 0x0008, out token)) throw new Win32Exception();
      try { using (var who = new WindowsIdentity(token)) return new WindowsPrincipal(who).IsInRole(WindowsBuiltInRole.Administrator); }
      finally { CloseHandle(token); }
    } finally { CloseHandle(process); }
  }
}
'@
Get-CimInstance Win32_Process -Filter "Name='$Name'" | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object {
  $parent = (Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue).ProcessName
  "$($_.ProcessId) $($_.Name) $(if ([Rights]::Admin($_.ProcessId)) { 'admin' } else { 'person' }) from $parent"
}
