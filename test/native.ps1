# Prints one JSON value. native.ps1 clipboard | window <title> | focus <title> | move <title> x y width height | pixel x y | priorities <pid>
$command = $args[0]
$rest = @($args | Select-Object -Skip 1)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(IntPtr kind, string title);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Rect leftTop);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, IntPtr extra);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
}
'@
[void][Win]::SetProcessDPIAware()

function Find($title) {
  $window = [Win]::FindWindow([IntPtr]::Zero, $title)
  if ($window -eq [IntPtr]::Zero) { throw "There is no window '$title'" }
  $window
}

$result = switch ($command) {
  'clipboard' { [Windows.Forms.Clipboard]::GetText() }
  'window' {
    $window = Find $rest[0]
    $rect = New-Object Win+Rect
    [void][Win]::GetWindowRect($window, [ref]$rect)
    $inside = New-Object Win+Rect
    [void][Win]::GetClientRect($window, [ref]$inside)
    $corner = New-Object Win+Rect
    [void][Win]::ClientToScreen($window, [ref]$corner)
    $style = [Win]::GetWindowLong($window, -20)
    $area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    @{
      visible = [Win]::IsWindowVisible($window)
      minimized = [Win]::IsIconic($window)
      onTop = ($style -band 0x8) -ne 0
      focusable = ($style -band 0x08000000) -eq 0
      bounds = @($rect.Left, $rect.Top, ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
      page = @($corner.Left, $corner.Top, $inside.Right, $inside.Bottom)
      workArea = @($area.X, $area.Y, $area.Width, $area.Height)
    }
  }
  'focus' {
    $window = Find $rest[0]
    if ([Win]::IsIconic($window)) { [void][Win]::ShowWindow($window, 9) }
    [void][Win]::SetForegroundWindow($window)
    Start-Sleep -Milliseconds 300
    if ([Win]::GetForegroundWindow() -ne $window) {
      # Windows doesn't let every program do that. A click on the title bar always counts.
      $rect = New-Object Win+Rect
      [void][Win]::GetWindowRect($window, [ref]$rect)
      [void][Win]::SetCursorPos([int](($rect.Left + $rect.Right) / 2), $rect.Top + 16)
      [Win]::mouse_event(6, 0, 0, 0, [IntPtr]::Zero)
      Start-Sleep -Milliseconds 300
    }
    [Win]::GetForegroundWindow() -eq $window
  }
  'move' {
    $x, $y, $width, $height = $rest[1..4]
    # On top for a moment, then the first of the normal windows.
    [void][Win]::SetWindowPos((Find $rest[0]), [IntPtr](-1), $x, $y, $width, $height, 0x10)
    [void][Win]::SetWindowPos((Find $rest[0]), [IntPtr](-2), $x, $y, $width, $height, 0x10)
    $true
  }
  'pixel' {
    $image = New-Object Drawing.Bitmap 1, 1
    [Drawing.Graphics]::FromImage($image).CopyFromScreen([int]$rest[0], [int]$rest[1], 0, 0, $image.Size)
    $color = $image.GetPixel(0, 0)
    , @($color.R, $color.G, $color.B)
  }
  'priorities' {
    # The app and the browser processes that belong to it, without the crash reporter.
    $all = Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe' OR ProcessId = $($rest[0])"
    $browser = $all | Where-Object { $_.ParentProcessId -eq $rest[0] }
    $ids = @($rest[0]) + @($browser.ProcessId) + @(($all | Where-Object { $_.ParentProcessId -in $browser.ProcessId -and $_.CommandLine -notmatch 'crashpad|utility' }).ProcessId)
    , @(Get-Process -Id $ids | ForEach-Object { "$($_.PriorityClass)" } | Sort-Object -Unique)
  }
}
ConvertTo-Json -Compress -Depth 4 -InputObject $result
