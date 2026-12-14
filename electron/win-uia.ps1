# UI Automation helper for Autonomous computer use.
# Input: JSON in $env:EA_UIA_REQUEST {op: read|find, window?, depth?, max?, id?, name?, type?}
# Output: JSON on stdout. Coordinates are physical screen pixels.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class EaWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
  [void][EaWin]::SetProcessDPIAware()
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
    $kids = $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($k in $kids) {
      try { if ($k.Current.Name -and $k.Current.Name.IndexOf($want, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $k } } catch {}
    }
    return $null
  }
  $h = [EaWin]::GetForegroundWindow()
  if ($h -eq [IntPtr]::Zero) { return $A::RootElement }
  try { return $A::FromHandle($h) } catch { return $A::RootElement }
}

Add-Type -AssemblyName System.Windows.Forms
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen

$root = TargetRoot
if ($null -eq $root) {
  @{ ok = $false; error = "No window title contains '$($req.window)'." } | ConvertTo-Json -Compress
  exit 0
}

$maxDepth = 7
if ($req.depth) { $maxDepth = [int]$req.depth }
$maxItems = 90
if ($req.max) { $maxItems = [int]$req.max }
$items = New-Object System.Collections.ArrayList
$truncated = $false

function Visit($el, [int]$depth) {
  if ($script:items.Count -ge $maxItems) { $script:truncated = $true; return }
  $child = $null
  try { $child = $walker.GetFirstChild($el) } catch {}
  while ($null -ne $child) {
    if ($script:items.Count -ge $maxItems) { $script:truncated = $true; return }
    $skip = $false
    $r = $null
    try {
      $c = $child.Current
      $r = $c.BoundingRectangle
      if ($c.IsOffscreen) { $skip = $true }
      if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { $skip = $true }
      elseif (-not $r.IntersectsWith((New-Object System.Windows.Rect $vs.X, $vs.Y, $vs.Width, $vs.Height))) { $skip = $true }
    } catch { $skip = $true }
    if (-not $skip) {
      $c = $child.Current
      $name = Clip $c.Name 80
      $val = ValueOf $child
      if ($val -ne $null) { $val = Clip ([string]$val) 120 }
      $type = TypeName $child
      # Drop nameless layout containers but still descend into them.
      $container = @('Pane','Group','Custom','Thumb','Separator','TitleBar') -contains $type
      if (-not ($container -and -not $name -and -not $val)) {
        [void]$script:items.Add([ordered]@{
          id = ShortId (Rid $child)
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
        })
      }
      if ($depth + 1 -lt $maxDepth) { Visit $child ($depth + 1) }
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
      if ($c.IsOffscreen -or $r.IsEmpty -or -not $c.Name) { continue }
      [void]$items.Add([ordered]@{ id = ShortId (Rid $k); rid = Rid $k; depth = 0; type = TypeName $k; name = Clip $c.Name 100; value = $null; enabled = [bool]$c.IsEnabled; x = [int][Math]::Round($r.X + $r.Width / 2); y = [int][Math]::Round($r.Y + $r.Height / 2); w = [int][Math]::Round($r.Width); h = [int][Math]::Round($r.Height) })
    } catch {}
  }
} else {
  Visit $root 0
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
  # Locate the live element again by runtime id and try patterns.
  $live = $null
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
  if ((Rid $root) -eq $match.rid) { $live = $root } else { FindRid $root 0 }
  $done = ''
  if ($live) {
    try {
      $r = $live.Current.BoundingRectangle
      if (-not $r.IsEmpty) { $match.x = [int][Math]::Round($r.X + $r.Width / 2); $match.y = [int][Math]::Round($r.Y + $r.Height / 2) }
    } catch {}
    if ($req.op -eq 'find' -and $req.set) {
      try {
        $p = $null
        if ($live.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and -not $p.Current.IsReadOnly) {
          try { $live.SetFocus() } catch {}
          $p.SetValue([string]$req.text)
          $done = 'value'
        }
      } catch { $done = '' }
      if (-not $done) { try { $live.SetFocus(); $done = 'focused' } catch {} }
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
              'select' { $obj.Select(); $done = 'select' }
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
  @{ ok = $true; element = $match; done = $done; window = $rootInfo } | ConvertTo-Json -Compress -Depth 6
  exit 0
}

@{ ok = $true; window = $rootInfo; items = $items; truncated = $truncated } | ConvertTo-Json -Compress -Depth 6
