# Starts a program without the rights of an administrator, as the desktop of a person has them: Windows' own level "normal user"
# (what runas /trustlevel uses) and a medium integrity. Prints its id. For CI machines.
param([Parameter(Mandatory)][string]$Program, [string]$Arguments = '', [switch]$NoWindow)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class Person {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup {
    public int Size; public string Reserved; public string Desktop; public string Title; public int X, Y, W, H, CX, CY, Fill, Flags; public short Show, More; public IntPtr MoreBytes, In, Out, Err;
  }
  [StructLayout(LayoutKind.Sequential)] struct Started { public IntPtr Process, Thread; public int Id, ThreadId; }
  [StructLayout(LayoutKind.Sequential)] struct Label { public IntPtr Sid; public int Attributes; }
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SaferCreateLevel(int scope, int level, int open, out IntPtr handle, IntPtr reserved);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SaferComputeTokenFromLevel(IntPtr level, IntPtr from, out IntPtr token, int flags, IntPtr reserved);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int kind, ref Label value, int length);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSidToSid(string text, out IntPtr sid);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUser(IntPtr token, string program, StringBuilder line, IntPtr a, IntPtr b, bool inherit, int flags, IntPtr env, string dir, ref Startup how, out Started started);
  static void Must(bool ok, string what) { if (!ok) { var why = new Win32Exception(); throw new Exception(what + ": " + why.Message); } }
  public static int Start(string program, string arguments, bool noWindow) {
    IntPtr level, token, medium;
    Must(SaferCreateLevel(2, 0x20000, 1, out level, IntPtr.Zero), "level");
    Must(SaferComputeTokenFromLevel(level, IntPtr.Zero, out token, 0, IntPtr.Zero), "token");
    Must(ConvertStringSidToSid("S-1-16-8192", out medium), "sid");
    var label = new Label { Sid = medium, Attributes = 0x20 };
    Must(SetTokenInformation(token, 25, ref label, Marshal.SizeOf(typeof(Label)) + 12), "integrity");
    var how = new Startup { Desktop = "winsta0\\default" }; how.Size = Marshal.SizeOf(typeof(Startup));
    Started started;
    Must(CreateProcessAsUser(token, program, new StringBuilder("\"" + program + "\" " + arguments), IntPtr.Zero, IntPtr.Zero, false, noWindow ? 0x08000000 : 0, IntPtr.Zero, null, ref how, out started), "start");
    return started.Id;
  }
}
'@
[Person]::Start($Program, $Arguments, $NoWindow)
