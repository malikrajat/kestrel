param(
  [string]$Exe = (Join-Path $PSScriptRoot "..\..\target\release\kestrel.exe")
)
# Automated native QA for S3 drag-out (Kestrel -> Windows Explorer).
# Requires an interactive Windows 11 desktop session, a built release binary
# (cargo build --release -p kestrel-desktop --features custom-protocol or tauri build),
# and an English-locale Windows. Uses UI Automation for coordinates plus SendInput-style
# mouse_event drags. Prints DRAG_OUT_EXPLORER_PASS or DRAG_OUT_EXPLORER_FAIL.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class NativeDragOut {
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
$dragFile = Join-Path $env:TEMP "kestrel-drag-out-$stamp.txt"
$payload = "kestrel drag-out verification $stamp"
Set-Content -LiteralPath $dragFile -Value $payload -Encoding UTF8
$destDir = Join-Path $env:TEMP "kestrel-drop-dest-$stamp"
New-Item -ItemType Directory -Force -Path $destDir | Out-Null
$expectedTarget = Join-Path $destDir (Split-Path $dragFile -Leaf)
$homeDir = Join-Path $env:TEMP "kestrel-dragout-home-$stamp"
New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
$env:KESTREL_HOME = $homeDir

$root = [System.Windows.Automation.AutomationElement]::RootElement
$app = Start-Process -FilePath $Exe -PassThru
$explorerHwnd = [IntPtr]::Zero
$content = ""
try {
  Start-Sleep -Seconds 7
  $win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, "Kestrel")))
  if (-not $win) { throw "app window not found" }
  [NativeDragOut]::Focus([IntPtr]$win.Current.NativeWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 500

  function Find-Button([string]$name) {
    $c = New-Object System.Windows.Automation.AndCondition(
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)),
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)))
    return $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $c)
  }
  $editCond = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, "Local file path to drag out")))
  $edit = $null
  for ($attempt = 0; $attempt -lt 5 -and -not $edit; $attempt++) {
    $spike = Find-Button "Spike tools"
    if (-not $spike) { Start-Sleep -Milliseconds 500; continue }
    $r = $spike.Current.BoundingRectangle
    [NativeDragOut]::Click([int]($r.Left + $r.Width / 2), [int]($r.Top + $r.Height / 2))
    Start-Sleep -Milliseconds 1400
    $edit = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond)
  }
  if (-not $edit) { throw "spike view did not open" }
  $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($dragFile)
  Start-Sleep -Milliseconds 400

  Start-Process explorer.exe -ArgumentList "`"$destDir`""
  Start-Sleep -Seconds 3
  $explorerWin = $null
  foreach ($w in $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    try { if ($w.Current.ClassName -eq "CabinetWClass" -and $w.Current.Name -like "*kestrel-drop-dest-$stamp*") { $explorerWin = $w; break } } catch {}
  }
  if (-not $explorerWin) { throw "Explorer destination window not found" }
  $explorerHwnd = [IntPtr]$explorerWin.Current.NativeWindowHandle
  # Dock Explorer topmost on the right edge (250px wide window is clamped to ~598px by Explorer).
  [NativeDragOut]::SetWindowPos($explorerHwnd, [IntPtr](-1), 1655, 120, 250, 700, 0x40) | Out-Null
  Start-Sleep -Milliseconds 900
  $er = $explorerWin.Current.BoundingRectangle
  $dropX = [int]($er.Left + $er.Width / 2)
  $dropY = [int]($er.Top + 300)

  [NativeDragOut]::Focus($explorerHwnd) | Out-Null
  Start-Sleep -Milliseconds 400
  [NativeDragOut]::Focus([IntPtr]$win.Current.NativeWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 500
  # Activate the app explicitly (the first mouse-down on an inactive window is consumed).
  [NativeDragOut]::Click(900, 136)
  Start-Sleep -Milliseconds 400

  $dragBtn = Find-Button "Start OS drag"
  if (-not $dragBtn) { throw "Start OS drag button not found" }
  $br = $dragBtn.Current.BoundingRectangle
  $sx = [int]($br.Left + $br.Width / 2)
  $sy = [int]($br.Top + $br.Height / 2)
  Write-Output "drag: app($sx,$sy) -> explorer($dropX,$dropY)"
  [NativeDragOut]::Drag($sx, $sy, $dropX, $dropY)
  Start-Sleep -Seconds 3

  if (Test-Path -LiteralPath $expectedTarget) {
    $content = (Get-Content -LiteralPath $expectedTarget -Raw).Trim()
  }
} catch {
  Write-Output "drag-out QA error: $_"
} finally {
  if ($explorerHwnd -ne [IntPtr]::Zero) { [NativeDragOut]::PostMessage($explorerHwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
  if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
  Remove-Item -LiteralPath $dragFile -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $destDir -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $homeDir -Recurse -Force -ErrorAction SilentlyContinue
}
if ($content -eq $payload) { Write-Output "DRAG_OUT_EXPLORER_PASS" } else { Write-Output "DRAG_OUT_EXPLORER_FAIL (content=[$content])" }
