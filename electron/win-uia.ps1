# UI Automation helper for Autonomous computer use.
# Input: JSON in $env:EA_UIA_REQUEST {op: read|find, window?, depth?, max?, id?, name?, type?}
# Output: JSON on stdout. Coordinates are physical screen pixels.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  # Without the client-side providers, standard Win32 and WinForms controls appear as generic panes.
  try {
    $providerAssembly = [Reflection.Assembly]::Load('UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
    try {
      $manager = [System.Windows.Automation.AutomationElement].Assembly.GetType('MS.Internal.Automation.ProxyManager')
      $flags = [Reflection.BindingFlags]'Static,NonPublic,Public'
      $defaults = $manager.GetMethod('LoadDefaultProxies', $flags)
      [void]$defaults.Invoke($null, $null)
      $table = $manager.GetMethod('GetProxyDescriptionTable', $flags).Invoke($null, $null)
      if ($null -eq $table -or @($table).Count -eq 0) { throw 'No default providers' }
    } catch {
      # Some Windows builds fail to load the default providers; register the built-in table directly.
      $providersType = $providerAssembly.GetType('UIAutomationClientsideProviders.UIAutomationClientSideProviders')
      $providers = $providersType.GetField('ClientSideProviderDescriptionTable').GetValue($null)
      $set = $manager.GetMethod('AddToProxyDescriptionTable', $flags)
      [void]$set.Invoke($null, [object[]]@(,$providers))
    }
  } catch {}
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class EaWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr p);
  [DllImport("user32.dll",CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW")] public static extern IntPtr SendMessageTimeout(IntPtr h,uint m,IntPtr w,IntPtr l,uint f,uint t,out IntPtr r);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")] public static extern IntPtr SetText(IntPtr h,uint m,IntPtr w,string l,uint f,uint t,out IntPtr r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="PostMessageW")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="GetWindowTextW")] public static extern int GetWindowText(IntPtr h,System.Text.StringBuilder s,int n);
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h,ref PT p);
  public static void ClickTab(IntPtr h,int x,int y) {
    PT p; p.X=x; p.Y=y;
    if(!ScreenToClient(h,ref p)) return;
    IntPtr l=new IntPtr(((p.Y & 0xffff)<<16) | (p.X & 0xffff));
    PostMessage(h,0x0201,new IntPtr(1),l);
    PostMessage(h,0x0202,IntPtr.Zero,l);
  }
  public delegate bool EnumProc(IntPtr h,IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb,IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p,EnumProc cb,IntPtr l);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,System.Text.StringBuilder s,int n);
  public static System.Collections.Generic.List<IntPtr> Renderers(IntPtr p) {
    var found=new System.Collections.Generic.List<IntPtr>();
    EnumChildWindows(p,delegate(IntPtr h,IntPtr l) {
      var s=new System.Text.StringBuilder(256);
      GetClassName(h,s,s.Capacity);
      if(s.ToString()=="Chrome_RenderWidgetHostHWND" && IsWindowVisible(h)) found.Add(h);
      return true;
    },IntPtr.Zero);
    return found;
  }
  public static void Wake(IntPtr h) {
    IntPtr r;
    // UiaRootObjectId enables UI Automation; OBJID_CLIENT enables the legacy accessibility bridge.
    SendMessageTimeout(h,0x003D,IntPtr.Zero,new IntPtr(-25),2,150,out r);
    SendMessageTimeout(h,0x003D,IntPtr.Zero,new IntPtr(-4),2,150,out r);
  }
  public static IntPtr FindTitle(string want,bool exact) {
    IntPtr found=IntPtr.Zero;
    EnumProc cb=delegate(IntPtr h,IntPtr l) {
      if(!IsWindowVisible(h)) return true;
      System.Text.StringBuilder sb=new System.Text.StringBuilder(1024);
      GetWindowText(h,sb,sb.Capacity);
      string t=sb.ToString();
      if(t.Length==0) return true;
      bool match=exact ? string.Equals(t,want,System.StringComparison.OrdinalIgnoreCase) : t.IndexOf(want,System.StringComparison.OrdinalIgnoreCase)>=0;
      if(match) { found=h; return false; }
      return true;
    };
    EnumWindows(cb,IntPtr.Zero);
    System.GC.KeepAlive(cb);
    return found;
  }
}
"@
  $perMonitor = $false
  try { $perMonitor = [EaWin]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}
  if (-not $perMonitor) { [void][EaWin]::SetProcessDPIAware() }
} catch {
  @{ ok = $false; error = "UI Automation is not available: $($_.Exception.Message)" } | ConvertTo-Json -Compress
  exit 0
}

$req = $env:EA_UIA_REQUEST | ConvertFrom-Json
$A = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Rid($el) {
  try { return (($el.GetRuntimeId() | ForEach-Object { $_.ToString() }) -join '.') } catch { return '' }
}

function ShortId([string]$rid) {
  # Short stable id: last numbers of the runtime id.
  $parts = $rid.Split('.')
  if ($parts.Length -gt 2) { $parts = $parts[($parts.Length - 2)..($parts.Length - 1)] }
  return 'e' + ($parts -join '_')
}

function TypeName($el) {
  try { return $el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '' } catch { return 'Unknown' }
}

function ValueOf($el) {
  try {
    $p = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) {
      $v = $p.Current.Value
      if ($p.Current.IsReadOnly -eq $false -or $v) { return $v }
    }
  } catch {}
  try {
    $p = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { return $p.Current.ToggleState.ToString() }
  } catch {}
  try {
    $p = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { if ($p.Current.IsSelected) { return 'selected' } }
  } catch {}
  try {
    $p = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$p)) { return [string]$p.Current.Value }
  } catch {}
  return $null
}

function Clip([string]$s, [int]$n) {
  if ($null -eq $s) { return '' }
  $s = ($s -replace '\s+', ' ').Trim()
  if ($s.Length -gt $n) { return $s.Substring(0, $n) + '...' }
  return $s
}

function TargetRoot() {
  $want = [string]$req.window
  if ($want -eq 'desktop') { return $A::RootElement }
  if ($want) {
    if ($want -match '^id:(\d+)$') {
      try { return $A::FromHandle([IntPtr][long]$Matches[1]) } catch { return $null }
    }
    $kids = $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($k in $kids) {
      try { if ($k.Current.Name -and [string]::Equals($k.Current.Name,$want,[StringComparison]::OrdinalIgnoreCase)) { return $k } } catch {}
    }
    # Owned dialogs (message boxes, file pickers) are native top-level windows even when UIA nests them under their owner.
    $exactDialog = [EaWin]::FindTitle($want,$true)
    if ($exactDialog -ne [IntPtr]::Zero) {
      try { return $A::FromHandle($exactDialog) } catch {}
    }
    foreach ($k in $kids) {
      try { if ($k.Current.Name -and $k.Current.Name.IndexOf($want, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $k } } catch {}
    }
    $partialDialog = [EaWin]::FindTitle($want,$false)
    if ($partialDialog -ne [IntPtr]::Zero) {
      try { return $A::FromHandle($partialDialog) } catch {}
    }
    $processWant = $want -replace '\.exe$',''
    foreach ($k in $kids) {
      try {
        $proc = Get-Process -Id $k.Current.ProcessId -ErrorAction Stop
        if ([string]::Equals($proc.ProcessName,$processWant,[StringComparison]::OrdinalIgnoreCase) -and $k.Current.Name) { return $k }
      } catch {}
    }
    return $null
  }
  # Prefer the window the agent last acted on, supplied by the main process.
  if ($req.targetHandle) {
    try {
      $preferred = $A::FromHandle([IntPtr][long]$req.targetHandle)
      if ($preferred) { return $preferred }
    } catch {}
  }
  $h = [EaWin]::GetForegroundWindow()
  if ($h -eq [IntPtr]::Zero) { return $A::RootElement }
  try { return $A::FromHandle($h) } catch { return $A::RootElement }
}

Add-Type -AssemblyName System.Windows.Forms
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen

$root = TargetRoot
if ($null -eq $root) {
  @{ ok = $false; error = "No window title or app name matches '$($req.window)'. Use computer_window action list (or computer_read_screen with window desktop) to see the open windows." } | ConvertTo-Json -Compress
  exit 0
}

# Chromium and Electron build their accessibility tree only after a client asks for it.
function WakeAccessibility($element) {
  try {
    $native = [IntPtr]$element.Current.NativeWindowHandle
    if ($native -ne [IntPtr]::Zero) {
      $out = [IntPtr]::Zero
      [void][EaWin]::SendMessageTimeout($native,0x003D,[IntPtr]::Zero,[IntPtr](-4),2,150,[ref]$out)
    }
  } catch {}
}
$chromium = $false
try {
  $rootHandle = [IntPtr]$root.Current.NativeWindowHandle
  if ([string]$req.window -ne 'desktop' -and [string]$root.Current.ClassName -like 'Chrome_WidgetWin*') {
    $chromium = $true
    [EaWin]::Wake($rootHandle)
    foreach ($renderer in [EaWin]::Renderers($rootHandle)) {
      [EaWin]::Wake($renderer)
      try {
        $renderElement = $A::FromHandle($renderer)
        [void]$walker.GetFirstChild($renderElement)
      } catch {}
    }
    # Web content is created asynchronously after the first accessibility request.
    $docCondition = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
    $waitUntil = [DateTime]::UtcNow.AddMilliseconds($(if ($req.summary) { 400 } else { 2500 }))
    do {
      $doc = $null
      try { $doc = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $docCondition) } catch {}
      if ($doc -and $walker.GetFirstChild($doc)) { break }
      if ([DateTime]::UtcNow -ge $waitUntil) { break }
      Start-Sleep -Milliseconds 200
    } while ($true)
  }
} catch {}

$maxDepth = 7
if ($req.depth) { $maxDepth = [int]$req.depth }
# Web pages commonly nest their controls deeper than native dialogs.
if ($chromium -and ($req.defaultDepth -or $req.op -eq 'find' -or $req.summary)) {
  $maxDepth = [Math]::Max($maxDepth, 40)
}
$maxItems = 90
if ($req.max) { $maxItems = [int]$req.max }
$items = New-Object System.Collections.ArrayList
$truncated = $false
$popupWindows = New-Object System.Collections.ArrayList

function WindowKey($el) {
  try {
    $native = [Int64]$el.Current.NativeWindowHandle
    if ($native -ne 0) { return 'h' + $native }
  } catch {}
  return ''
}
$liveElements = @{}
$traversalClock = [Diagnostics.Stopwatch]::StartNew()

$deferredBrowserItems = New-Object System.Collections.ArrayList
$inWebContent = $false

function Visit($el, [int]$depth, [string]$parentKey = '') {
  if (-not $parentKey) {
    $parentKey = WindowKey $el
    if (-not $parentKey) { $parentKey = 'p' }
  }
  $index = -1
  if ($script:items.Count -ge $maxItems) { $script:truncated = $true; return }
  if ($chromium -and $traversalClock.Elapsed.TotalSeconds -gt 15) { $script:truncated = $true; return }
  $child = $null
  try { $child = $walker.GetFirstChild($el) } catch {}
  while ($null -ne $child) {
    if ($script:items.Count -ge $maxItems) { $script:truncated = $true; return }
    $index++
    $childKey = WindowKey $child
    if (-not $childKey) { $childKey = $parentKey + '_' + $index }
    $skip = $false
    $r = $null
    try {
      $c = $child.Current
      $r = $c.BoundingRectangle
      if ($c.IsOffscreen) { $skip = $true }
      if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { $skip = $true }
      elseif (-not $r.IntersectsWith((New-Object System.Windows.Rect $vs.X, $vs.Y, $vs.Width, $vs.Height))) { $skip = $true }
    } catch { $skip = $true }
    # Descend into hidden layout containers and collapsed combo boxes, but do not list missing geometry.
    if (-not $skip) {
      $c = $child.Current
      $name = Clip $c.Name 80
      $val = ''
      if ($c.IsPassword) { $val = '' } else { $val = ValueOf $child }
      if (-not $name -and $c.AutomationId -and $c.ControlType.ProgrammaticName -match 'Edit|ComboBox|Button') { $name = Clip $c.AutomationId 80 }
      if ($val -ne $null -and $val -ne '') { $val = Clip ([string]$val) 120 }
      $type = TypeName $child
      # Drop nameless layout containers but still descend into them.
      $container = @('Pane','Group','Custom','Thumb','Separator','TitleBar') -contains $type
      $include = -not ($container -and -not $name -and -not $val)
      if ($include -and $req.query -and $req.op -eq 'read') {
        $q = [string]$req.query
        $include = ([string]$name).ToLowerInvariant().Contains($q.ToLowerInvariant()) -or
          ([string]$val).ToLowerInvariant().Contains($q.ToLowerInvariant()) -or
          ([string]$type).ToLowerInvariant() -eq $q.ToLowerInvariant()
      }
      if ($include) {
        $script:liveElements[$childKey] = $child
        $entry = [ordered]@{
          id = $childKey
          rid = Rid $child
          depth = $depth
          type = $type
          name = $name
          value = $val
          enabled = [bool]$c.IsEnabled
          x = [int][Math]::Round($r.X + $r.Width / 2)
          y = [int][Math]::Round($r.Y + $r.Height / 2)
          w = [int][Math]::Round($r.Width)
          h = [int][Math]::Round($r.Height)
        }
        if ($chromium -and -not $script:inWebContent -and $type -ne 'Document') {
          [void]$script:deferredBrowserItems.Add($entry)
        } else {
          [void]$script:items.Add($entry)
        }
      }
      if ($depth + 1 -lt $maxDepth) {
        $wasWeb = $script:inWebContent
        if ($chromium -and $type -eq 'Document') { $script:inWebContent = $true }
        try { Visit $child ($depth + 1) $childKey }
        finally { $script:inWebContent = $wasWeb }
      }
    } elseif ($depth + 1 -lt $maxDepth) {
      try {
        $hiddenType = TypeName $child
        if ($hiddenType -in @('Pane','Group','Custom','Window','Document','List','ComboBox') -and -not $child.Current.IsOffscreen) {
          Visit $child ($depth + 1) $childKey
        }
      } catch {}
    }
    try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
  }
}

# Include the root window itself.
try {
  $rc = $root.Current
  $rootInfo = [ordered]@{ title = Clip $rc.Name 120; type = TypeName $root }
} catch { $rootInfo = [ordered]@{ title = ''; type = '' } }

if ([string]$req.window -eq 'desktop') {
  # Top-level windows only.
  $kids = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($k in $kids) {
    try {
      $c = $k.Current
      $r = $c.BoundingRectangle
      $minimized = $false
      try { $minimized = [EaWin]::IsIconic([IntPtr]$c.NativeWindowHandle) } catch {}
      if ((-not $minimized -and ($c.IsOffscreen -or $r.IsEmpty)) -or -not $c.Name) { continue }
      if ($minimized) { $r = New-Object System.Windows.Rect 0,0,0,0 }
      [void]$items.Add([ordered]@{ id = $(if (WindowKey $k) { WindowKey $k } else { ShortId (Rid $k) }); rid = Rid $k; depth = 0; type = TypeName $k; name = Clip $c.Name 100; value = $(if ($minimized) { 'minimized' } else { $null }); enabled = [bool]$c.IsEnabled; x = [int][Math]::Round($r.X + $r.Width / 2); y = [int][Math]::Round($r.Y + $r.Height / 2); w = [int][Math]::Round($r.Width); h = [int][Math]::Round($r.Height) })
    } catch {}
  }
} else {
  Visit $root 0
  # Web content is collected first so browser controls do not consume the available entries.
  if ($deferredBrowserItems.Count -gt ($maxItems - $items.Count)) { $truncated = $true }
  foreach ($priority in @(0, 1)) {
    foreach ($entry in $deferredBrowserItems) {
      $kind = if ($entry.type -in @('Edit','ComboBox')) { 0 } else { 1 }
      if ($kind -eq $priority -and $items.Count -lt $maxItems) { [void]$items.Add($entry) }
    }
  }
  try {
    $rootPid = $root.Current.ProcessId
    $rootId = Rid $root
    $tops = $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($topWindow in $tops) {
      try {
        $tc = $topWindow.Current
        if ($tc.ProcessId -eq $rootPid -and (Rid $topWindow) -ne $rootId -and -not $tc.IsOffscreen) {
          $popupType = TypeName $topWindow
          if ($popupType -in @('Menu','List','ToolTip') -or $tc.ClassName -in @('#32768','ComboLBox')) {
            [void]$popupWindows.Add($topWindow)
            Visit $topWindow 0
          }
        }
      } catch {}
    }
  } catch {}
}

if ($req.op -eq 'find') {
  $match = $null
  $wantId = [string]$req.id
  $wantName = [string]$req.name
  $wantType = [string]$req.type
  foreach ($it in $items) {
    if ($wantId) {
      if ($it.id -eq $wantId -or $it.rid -eq $wantId) { $match = $it; break }
      continue
    }
    if ($wantName) {
      $nameOk = $it.name -and ($it.name.IndexOf($wantName, [StringComparison]::OrdinalIgnoreCase) -ge 0)
      $typeOk = (-not $wantType) -or ($it.type -ieq $wantType)
      if ($nameOk -and $typeOk) {
        if ($it.name -ieq $wantName) { $match = $it; break }
        if ($null -eq $match) { $match = $it }
      }
    }
  }
  if ($null -eq $match) {
    @{ ok = $false; error = 'No matching element. Call computer_read_screen again to get current ids.' ; window = $rootInfo } | ConvertTo-Json -Compress -Depth 5
    exit 0
  }
  # Elements can move between reads. Never act on a different element that inherited an old id.
  if ($wantId -and $req.expected) {
    $expected = $req.expected
    $sameType = [string]$match.type -eq [string]$expected.type
    $sameName = [string]$match.name -eq [string]$expected.name
    if (-not $sameType -or (-not $sameName -and $match.type -notin @('Edit','Document','ComboBox'))) {
      $candidates = @($items | Where-Object { $_.type -eq $expected.type -and $_.name -eq $expected.name })
      if ($candidates.Count -eq 1) {
        $match = $candidates[0]
      } else {
        @{ ok = $false; error = 'The element changed since it was read. Call computer_read_screen again to get current ids.'; window = $rootInfo } | ConvertTo-Json -Compress -Depth 5
        exit 0
      }
    }
  }
  if (-not $match.enabled) {
    @{ ok = $false; error = "The element '$($match.name)' is disabled. Choose another control or enable it first."; window = $rootInfo } | ConvertTo-Json -Compress -Depth 5
    exit 0
  }
  # Use the element collected during the read; search again only for top-level windows.
  $live = $null
  if ($liveElements.ContainsKey([string]$match.id)) { $live = $liveElements[[string]$match.id] }
  function FindRid($el, [int]$depth) {
    if ($depth -gt 25 -or $script:live) { return }
    $child = $null
    try { $child = $walker.GetFirstChild($el) } catch {}
    while ($null -ne $child) {
      if ((Rid $child) -eq $match.rid) { $script:live = $child; return }
      FindRid $child ($depth + 1)
      if ($script:live) { return }
      try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
    }
  }
  if (-not $live) {
    if ((Rid $root) -eq $match.rid) { $live = $root } else { FindRid $root 0 }
  }
  if (-not $live) {
    foreach ($popup in $popupWindows) {
      FindRid $popup 0
      if ($live) { break }
    }
  }
  $done = ''
  if ($live) {
    try {
      if ($live.Current.IsOffscreen) {
        $scrollPattern = $null
        if ($live.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern,[ref]$scrollPattern)) { $scrollPattern.ScrollIntoView() }
      }
    } catch {}
    try {
      $r = $live.Current.BoundingRectangle
      if (-not $r.IsEmpty) { $match.x = [int][Math]::Round($r.X + $r.Width / 2); $match.y = [int][Math]::Round($r.Y + $r.Height / 2) }
    } catch {}
    if ($req.op -eq 'find' -and $req.set) {
      try {
        $p = $null
        if ($live.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and -not $p.Current.IsReadOnly) {
          $p.SetValue([string]$req.text)
          $done = 'value'
        }
      } catch { $done = '' }
      if (-not $done) {
        try {
          $native = [IntPtr]$live.Current.NativeWindowHandle
          $cls = [string]$live.Current.ClassName
          if ($native -ne [IntPtr]::Zero -and $cls -match 'EDIT|RichEdit') {
            $out = [IntPtr]::Zero
            $ok = [EaWin]::SetText($native,0x000C,[IntPtr]::Zero,[string]$req.text,2,2000,[ref]$out)
            if ($ok -ne [IntPtr]::Zero -and $out -ne [IntPtr]::Zero) { $done = 'value' }
          }
        } catch {}
      }
    } else {
      foreach ($pat in @(
        @{ p = [System.Windows.Automation.InvokePattern]::Pattern; n = 'invoke' },
        @{ p = [System.Windows.Automation.TogglePattern]::Pattern; n = 'toggle' },
        @{ p = [System.Windows.Automation.SelectionItemPattern]::Pattern; n = 'select' },
        @{ p = [System.Windows.Automation.ExpandCollapsePattern]::Pattern; n = 'expand' }
      )) {
        if ($done) { break }
        try {
          $obj = $null
          if ($live.TryGetCurrentPattern($pat.p, [ref]$obj)) {
            switch ($pat.n) {
              'invoke' { $obj.Invoke() ; $done = 'invoke' }
              'toggle' { $obj.Toggle(); $done = 'toggle' }
              'select' {
                $obj.Select()
                $done = 'select'
                Start-Sleep -Milliseconds 80
                try {
                  if (-not $obj.Current.IsSelected) {
                    # Some classic tab controls accept Select() without changing the selected tab.
                    if ((TypeName $live) -eq 'TabItem') {
                      $tabParent = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($live)
                      $tabHandle = [IntPtr]$tabParent.Current.NativeWindowHandle
                      if ($tabHandle -ne [IntPtr]::Zero -and [string]$tabParent.Current.ClassName -match 'SysTabControl32') {
                        $rect = $live.Current.BoundingRectangle
                        [EaWin]::ClickTab($tabHandle, [int]($rect.X + $rect.Width / 2), [int]($rect.Y + $rect.Height / 2))
                        Start-Sleep -Milliseconds 150
                      }
                    }
                    if (-not $obj.Current.IsSelected) { $done = '' }
                  }
                } catch {}
              }
              'expand' {
                if ($obj.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) { $obj.Expand() } else { $obj.Collapse() }
                $done = 'expand'
              }
            }
          }
        } catch { $done = '' }
      }
    }
  }
  $rootIdForReply = '0'
  try { $rootIdForReply = [string]$root.Current.NativeWindowHandle } catch {}
  @{ ok = $true; element = $match; done = $done; window = $rootInfo; handle = $rootIdForReply } | ConvertTo-Json -Compress -Depth 6
  exit 0
}

$rootIdForReply = '0'
try { $rootIdForReply = [string]$root.Current.NativeWindowHandle } catch {}
@{ ok = $true; window = $rootInfo; items = $items; truncated = $truncated; handle = $rootIdForReply } | ConvertTo-Json -Compress -Depth 6
