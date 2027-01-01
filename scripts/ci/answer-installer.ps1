# Waits for a window of a program that contains a text, prints it and presses one of its buttons, as a person would.
#   -Process  the start of the program's name   -Text  a part of the text   -Button  1 = OK, Next or Finish, 2 = Cancel, 0 = only look
# Prints SEEN and the texts of the window, or NOT SEEN after -Seconds.
param([string]$Process, [string]$Text, [int]$Button = 0, [int]$Seconds = 60)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Dialogs {
  delegate bool Each(IntPtr window, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr more);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr w, uint m, IntPtr a, StringBuilder b, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w, uint m, IntPtr a, IntPtr b);
  static string TextOf(IntPtr window) {
    var text = new StringBuilder(2048); IntPtr result;
    SendMessageTimeout(window, 0x000D, (IntPtr)text.Capacity, text, 2, 500, out result); // WM_GETTEXT
    return text.ToString().Trim();
  }
  public static IntPtr Find(int[] processes, string part, List<string> texts) {
    var found = IntPtr.Zero;
    EnumWindows((window, _) => {
      uint process; GetWindowThreadProcessId(window, out process);
      if (Array.IndexOf(processes, (int)process) < 0) return true;
      var all = new List<string> { TextOf(window) };
      EnumChildWindows(window, (child, __) => { all.Add(TextOf(child)); return true; }, IntPtr.Zero);
      if (!all.Exists(t => t.Contains(part))) return true;
      found = window; texts.AddRange(all.FindAll(t => t != "")); return false;
    }, IntPtr.Zero);
    return found;
  }
  public static void Press(IntPtr window, int button) { PostMessage(window, 0x0111, (IntPtr)button, IntPtr.Zero); } // WM_COMMAND
}
'@
$end = (Get-Date).AddSeconds($Seconds)
do {
  $ids = [int[]]@(Get-Process | Where-Object { $_.ProcessName -like "$Process*" } | ForEach-Object { $_.Id })
  $texts = New-Object 'System.Collections.Generic.List[string]'
  $window = [Dialogs]::Find($ids, $Text, $texts)
  if ($window -ne [IntPtr]::Zero) {
    Write-Output "SEEN $(($texts -join ' | ') -replace '\s+', ' ')"
    if ($Button) { Start-Sleep -Milliseconds 500; [Dialogs]::Press($window, $Button) }
    exit 0
  }
  Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $end)
Write-Output 'NOT SEEN'
