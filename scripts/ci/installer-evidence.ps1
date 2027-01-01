# What a person would see and what holds the files while an installer does not go on. Only reads; for CI machines.
#   -Folder  the installed program   -Picture  where the picture of the desktop goes   -Files  a text file with paths to ask about
param([string]$Folder, [string]$Picture = '', [string]$Files = '')
$ErrorActionPreference = 'Continue'

$names = '^(Whisperio|old-uninstaller|Uninstall|Un_)'
Write-Output '# Processes'
Get-CimInstance Win32_Process |
  Where-Object { $_.Name -match $names -or ($_.ExecutablePath -and $Folder -and $_.ExecutablePath.StartsWith($Folder, 'CurrentCultureIgnoreCase')) } |
  ForEach-Object { "$($_.ProcessId) (from $($_.ParentProcessId)) $($_.Name): $($_.CommandLine)" }

Write-Output '# Windows'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$all = [System.Windows.Automation.Condition]::TrueCondition
foreach ($window in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $all)) {
  $process = (Get-Process -Id $window.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName
  if ($process -notmatch $names) { continue }
  Write-Output "[$process] $($window.Current.Name)"
  foreach ($part in $window.FindAll('Descendants', $all)) {
    if ($part.Current.Name) { Write-Output "    $($part.Current.ControlType.ProgrammaticName -replace 'ControlType\.', ''): $($part.Current.Name)" }
  }
}

if ($Files -and (Test-Path $Files)) {
  Write-Output '# Who holds the files'
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Holders {
  [StructLayout(LayoutKind.Sequential)] public struct Unique { public int Id; public System.Runtime.InteropServices.ComTypes.FILETIME Start; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Info {
    public Unique Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
    public int Type; public uint Status; public uint Session; [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int flags, string key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint n, string[] files, uint a, IntPtr b, uint c, string[] d);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint count, [In, Out] Info[] infos, ref uint reasons);
  public static List<string> Of(string file) {
    var found = new List<string>(); uint h;
    if (RmStartSession(out h, 0, Guid.NewGuid().ToString("N")) != 0) return found;
    try {
      if (RmRegisterResources(h, 1, new[] { file }, 0, IntPtr.Zero, 0, null) != 0) return found;
      uint needed, count = 16, reasons = 0; var infos = new Info[16];
      if (RmGetList(h, out needed, ref count, infos, ref reasons) == 0)
        for (var i = 0; i < count; i++) found.Add(infos[i].Process.Id + " " + infos[i].Name);
    } finally { RmEndSession(h); }
    return found;
  }
}
'@
  Get-Content $Files -Encoding UTF8 | Select-Object -First 10 | ForEach-Object { "${_}: $(([Holders]::Of($_)) -join ', ')" }
}

if ($Picture) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
  $graphics = [System.Drawing.Graphics]::FromImage($image)
  $graphics.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
  $image.Save($Picture, [System.Drawing.Imaging.ImageFormat]::Png)
}
