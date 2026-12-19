param(
  [string]$Exe = (Join-Path $PSScriptRoot "..\..\target\release\kestrel.exe")
)
# Automated native QA for S3 drag-in (Windows Explorer -> Kestrel drop zone).
# Requires an interactive Windows 11 desktop session, a built release binary and
# English-locale Windows. Prints DRAG_IN_EXPLORER_PASS or DRAG_IN_EXPLORER_FAIL.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class NativeDragIn {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int X, int Y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
  public static void Focus(IntPtr hWnd) { ShowWindow(hWnd, 9); SetForegroundWindow(hWnd); System.Threading.Thread.Sleep(450); }
  public static void Click(int x, int y) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(150);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(70);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
  public static void MoveTo(int x, int y) {
    SetCursorPos(x, y);
    mouse_event(0x0001, 1, 0, 0, UIntPtr.Zero);
    mouse_event(0x0001, -1, 0, 0, UIntPtr.Zero);
  }
  public static void Drag(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1); System.Threading.Thread.Sleep(350);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(600);
    int steps = 40;
    for (int i = 1; i <= steps; i++) {
      MoveTo(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
      System.Threading.Thread.Sleep(30);
    }
    System.Threading.Thread.Sleep(700);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
}
"@

$stamp = Get-Date -Format 'yyyyMMddHHmmss'
$srcDir = Join-Path $env:TEMP "kestrel-dragin-src-$stamp"
New-Item -ItemType Directory -Force -Path $srcDir | Out-Null
$fileName = "kestrel-drag-in-$stamp.txt"
$srcFile = Join-Path $srcDir $fileName
Set-Content -LiteralPath $srcFile -Value "kestrel drag-in verification $stamp" -Encoding UTF8
$homeDir = Join-Path $env:TEMP "kestrel-dragin-home-$stamp"
New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
$env:KESTREL_HOME = $homeDir

$root = [System.Windows.Automation.AutomationElement]::RootElement
$app = Start-Process -FilePath $Exe -PassThru
$explorerHwnd = [IntPtr]::Zero
$dropLog = ""
try {
  Start-Sleep -Seconds 7
  $win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, "Kestrel")))
  if (-not $win) { throw "app window not found" }
  [NativeDragIn]::Focus([IntPtr]$win.Current.NativeWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 500

  function Find-Button([string]$name) {
    $c = New-Object System.Windows.Automation.AndCondition(
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)),
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)))
    return $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $c)
  }
  $textCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
  $editCond = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, "Local file path to drag out")))
  $edit = $null
  for ($attempt = 0; $attempt -lt 5 -and -not $edit; $attempt++) {
    $spike = Find-Button "Spike tools"
    if (-not $spike) { Start-Sleep -Milliseconds 500; continue }
    $r = $spike.Current.BoundingRectangle
    [NativeDragIn]::Click([int]($r.Left + $r.Width / 2), [int]($r.Top + $r.Height / 2))
    Start-Sleep -Milliseconds 1400
    $edit = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond)
  }
  if (-not $edit) { throw "spike view did not open" }

  $dropHint = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.AndCondition(
    $textCond,
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, "Drop files or folders here (from Explorer, Nautilus or Dolphin).")))))
  if (-not $dropHint) { throw "drop zone hint not found" }
  $dr = $dropHint.Current.BoundingRectangle
  $dropX = [int]($dr.Left - 8)
  $dropY = [int]($dr.Top + 8)

  Start-Process explorer.exe -ArgumentList "`"$srcDir`""
  Start-Sleep -Seconds 3
  $explorerWin = $null
  foreach ($w in $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    try { if ($w.Current.ClassName -eq "CabinetWClass" -and $w.Current.Name -like "*kestrel-dragin-src-$stamp*") { $explorerWin = $w; break } } catch {}
  }
  if (-not $explorerWin) { throw "Explorer source window not found" }
  $explorerHwnd = [IntPtr]$explorerWin.Current.NativeWindowHandle
  # Dock Explorer topmost on the right; keep the app drop point (left part of its card) exposed.
  [NativeDragIn]::SetWindowPos($explorerHwnd, [IntPtr](-1), 1300, 120, 620, 700, 0x40) | Out-Null
  Start-Sleep -Milliseconds 1200

  $item = $null
  foreach ($ct in @([System.Windows.Automation.ControlType]::ListItem, [System.Windows.Automation.ControlType]::DataItem, [System.Windows.Automation.ControlType]::Text)) {
    $cond = New-Object System.Windows.Automation.AndCondition(
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $ct)),
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $fileName)))
    $item = $explorerWin.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
    if ($item) { break }
  }
  if (-not $item) { throw "file item not found in Explorer UIA" }
  $ir = $item.Current.BoundingRectangle
  $ix = [int][Math]::Min($ir.Left + 80, 1880)
  $iy = [int]($ir.Top + [Math]::Min($ir.Height / 2, 12))
  Write-Output "drag: explorer($ix,$iy) -> app($dropX,$dropY)"

  [NativeDragIn]::Focus($explorerHwnd) | Out-Null
  Start-Sleep -Milliseconds 500
  [NativeDragIn]::Drag($ix, $iy, $dropX, $dropY)
  Start-Sleep -Seconds 2

  $texts = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $textCond)
  foreach ($t in $texts) {
    $n = $t.Current.Name
    if ($n -and ($n -match "path\(s\)")) { $dropLog = $n }
  }
} catch {
  Write-Output "drag-in QA error: $_"
} finally {
  if ($explorerHwnd -ne [IntPtr]::Zero) { [NativeDragIn]::PostMessage($explorerHwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
  if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
  Remove-Item -LiteralPath $srcDir -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $homeDir -Recurse -Force -ErrorAction SilentlyContinue
}
if ($dropLog -match "drop .* 1 path") { Write-Output "DRAG_IN_EXPLORER_PASS" } else { Write-Output "DRAG_IN_EXPLORER_FAIL (log=[$dropLog])" }
