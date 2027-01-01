param([string]$Dir, [string]$Title)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FixtureDpi {
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
try { [void][FixtureDpi]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$script:events = New-Object System.Collections.ArrayList
$script:messageResult = ''
function Log([string]$e) { [void]$script:events.Add($e) }

$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.StartPosition = 'Manual'
$form.AutoScaleMode = 'None'
$form.Location = New-Object System.Drawing.Point(40,40)
$form.ClientSize = New-Object System.Drawing.Size(900,650)
$form.TopMost = $true
$form.KeyPreview = $true

$controls = [ordered]@{}
function AddControl([string]$name, $c, [int]$x, [int]$y, [int]$w, [int]$h) {
 $c.Location = New-Object System.Drawing.Point($x,$y)
 $c.Size = New-Object System.Drawing.Size($w,$h)
 $c.Name = $name
 $c.AccessibleName = $name
 $form.Controls.Add($c)
 $controls[$name] = $c
}

$menu = New-Object System.Windows.Forms.MenuStrip
$actions = New-Object System.Windows.Forms.ToolStripMenuItem('Test menu')
$choose = New-Object System.Windows.Forms.ToolStripMenuItem('Menu choice')
$choose.Add_Click({ Log 'menu' })
[void]$actions.DropDownItems.Add($choose)
[void]$menu.Items.Add($actions)
$form.Controls.Add($menu)
$form.MainMenuStrip = $menu

$button = New-Object System.Windows.Forms.Button
$button.Text = 'Test button'
$button.Add_Click({ Log 'button' })
AddControl 'Test button' $button 15 40 150 35

$check = New-Object System.Windows.Forms.CheckBox
$check.Text = 'Test checkbox'
AddControl 'Test checkbox' $check 180 40 150 35

$edit = New-Object System.Windows.Forms.TextBox
$edit.AccessibleName = 'Test edit'
AddControl 'Test edit' $edit 15 90 320 30

$multi = New-Object System.Windows.Forms.TextBox
$multi.Multiline = $true
$multi.AcceptsReturn = $true
AddControl 'Test multiline' $multi 15 130 320 100

$combo = New-Object System.Windows.Forms.ComboBox
$combo.DropDownStyle = 'DropDownList'
[void]$combo.Items.AddRange(@('Red','Green','Blue'))
$combo.SelectedIndex = 0
AddControl 'Test combo' $combo 15 245 320 30

$list = New-Object System.Windows.Forms.ListBox
[void]$list.Items.AddRange(@('List one','List two','List three'))
AddControl 'Test list' $list 15 290 155 110

$tree = New-Object System.Windows.Forms.TreeView
$parent = $tree.Nodes.Add('Tree parent')
[void]$parent.Nodes.Add('Tree child')
AddControl 'Test tree' $tree 180 290 155 110

$tabs = New-Object System.Windows.Forms.TabControl
$t1 = New-Object System.Windows.Forms.TabPage
$t1.Text = 'Tab one'
$t2 = New-Object System.Windows.Forms.TabPage
$t2.Text = 'Tab two'
$tabs.TabPages.Add($t1); $tabs.TabPages.Add($t2)
AddControl 'Test tabs' $tabs 15 415 320 75

$pad = New-Object System.Windows.Forms.Panel
$pad.BackColor = [System.Drawing.Color]::LightSteelBlue
AddControl 'Test pad' $pad 360 40 520 120
$pad.Add_MouseDown({
 param($s,$e)
 Log ('pad-down-' + $e.Button.ToString())
 $script:dragStart = $true
})
$pad.Add_MouseUp({ param($s,$e) Log ('pad-up-' + $e.Button.ToString()) })
$pad.Add_MouseDoubleClick({ param($s,$e) Log 'pad-double' })
$context = New-Object System.Windows.Forms.ContextMenuStrip
$ci = $context.Items.Add('Context choice')
$ci.Add_Click({ Log 'context-choice' })
$context.Add_Opened({ Log 'context-open' })
$pad.ContextMenuStrip = $context

$scroll = New-Object System.Windows.Forms.Panel
$scroll.BackColor = [System.Drawing.Color]::LightGoldenrodYellow
$scroll.AutoScroll = $true
AddControl 'Test scroll' $scroll 360 180 240 220
$big = New-Object System.Windows.Forms.Label
$big.Text = 'Scrollable content'
$big.Size = New-Object System.Drawing.Size(1200,1200)
$scroll.Controls.Add($big)

$drop = New-Object System.Windows.Forms.Label
$drop.Text = 'Drop here'
$drop.BackColor = [System.Drawing.Color]::LightGreen
$drop.AllowDrop = $true
AddControl 'Test drop' $drop 620 180 260 100
$pad.Add_MouseMove({
 param($s,$e)
 if ($script:dragStart -and $e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
   Log 'pad-drag'
 }
})
$drop.Add_DragEnter({ param($s,$e) $e.Effect = [System.Windows.Forms.DragDropEffects]::Copy })
$drop.Add_DragDrop({ param($s,$e) Log 'drop' })
$drop.Add_MouseUp({ param($s,$e) Log 'drop-up' })

$msg = New-Object System.Windows.Forms.Button
$msg.Text = 'Show message'
$msg.Add_Click({
 [void][System.Windows.Forms.MessageBox]::Show($form,'Self-test message',$Title + ' message')
 $script:messageResult = 'closed'
})
AddControl 'Show message' $msg 620 300 260 35

$picker = New-Object System.Windows.Forms.Button
$picker.Text = 'Show file picker'
$script:picked = ''
$picker.Add_Click({
 $d = New-Object System.Windows.Forms.OpenFileDialog
 $d.Title = $Title + ' open'
 if ($d.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) { $script:picked = $d.FileName }
 $d.Dispose()
})
AddControl 'Show file picker' $picker 620 345 260 35

$save = New-Object System.Windows.Forms.Button
$save.Text = 'Show save picker'
$script:saved = ''
$save.Add_Click({
 Log 'save dialog requested'
 $d = New-Object System.Windows.Forms.SaveFileDialog
 $d.Title = $Title + ' save'
 if ($d.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
   $script:saved = $d.FileName
   [IO.File]::WriteAllText($d.FileName,'saved')
 }
 $d.Dispose()
})
AddControl 'Show save picker' $save 620 390 260 35

$delayed = New-Object System.Windows.Forms.Label
$delayed.Text = 'Waiting'
AddControl 'Delayed status' $delayed 15 510 320 30
$delayed.AccessibleName = $null

$pad.Add_MouseClick({ param($s,$e) Log ('pad-click-' + $e.Button.ToString()) })
$scroll.Add_MouseWheel({ param($s,$e) Log ('wheel-' + $e.Delta) })
$form.Add_KeyDown({
 param($s,$e)
 if ($e.Control -and $e.Shift -and $e.KeyCode -eq [System.Windows.Forms.Keys]::F8) { Log 'combo' }
})

$wheelFilter = @'
'@

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$script:busy = $false
$timer.Add_Tick({
 $cmd = Join-Path $Dir 'command.json'
 if (Test-Path $cmd) {
   try {
     $c = [IO.File]::ReadAllText($cmd) | ConvertFrom-Json
     Remove-Item $cmd -Force
     switch ($c.op) {
       'clear' {
         $script:events.Clear()
         $edit.Text = ''; $multi.Text = ''
       }
       'close-menus' { $context.Close(); $actions.DropDown.Close(); $combo.DroppedDown = $false }
       'delay' {
         $delayed.Text = 'Waiting'
         $script:delayAt = (Get-Date).AddMilliseconds(1000)
       }
       'bounds' { $form.SetBounds([int]$c.x,[int]$c.y,[int]$c.w,[int]$c.h) }
       'restore' { $form.WindowState = 'Normal' }
     }
   } catch {}
 }
 if ($script:delayAt -and (Get-Date) -ge $script:delayAt) { $delayed.Text = 'Loaded'; $script:delayAt = $null }
 $pos = [ordered]@{}
 foreach ($k in $controls.Keys) {
   $c = $controls[$k]
   $p = $c.PointToScreen((New-Object System.Drawing.Point([int]($c.Width/2),[int]($c.Height/2))))
   $pos[$k] = @($p.X,$p.Y)
 }
 function CenterOf($item) { return $item }
 $mp = $menu.PointToScreen((New-Object System.Drawing.Point(($actions.Bounds.X + [int]($actions.Bounds.Width/2)),($actions.Bounds.Y + [int]($actions.Bounds.Height/2)))))
 $pos['Test menu'] = @($mp.X,$mp.Y)
 if ($actions.DropDown.Visible) {
   $p = $actions.DropDown.PointToScreen((New-Object System.Drawing.Point([int]($choose.Bounds.X+$choose.Bounds.Width/2),[int]($choose.Bounds.Y+$choose.Bounds.Height/2))))
   $pos['Menu choice'] = @($p.X,$p.Y)
 }
 if ($context.Visible) {
   $p = $context.PointToScreen((New-Object System.Drawing.Point([int]($ci.Bounds.X+$ci.Bounds.Width/2),[int]($ci.Bounds.Y+$ci.Bounds.Height/2))))
   $pos['Context choice'] = @($p.X,$p.Y)
 }
 $tab = $tabs.GetTabRect(1)
 $p = $tabs.PointToScreen((New-Object System.Drawing.Point(($tab.X+[int]($tab.Width/2)),($tab.Y+[int]($tab.Height/2)))))
 $pos['Tab two'] = @($p.X,$p.Y)

 $state = [ordered]@{
   handle = $form.Handle.ToInt64(); pid = $PID; pos = $pos
   events = @($script:events.ToArray()); edit = $edit.Text; multi = $multi.Text
   check = [bool]$check.Checked; combo = [string]$combo.SelectedItem; list = [string]$list.SelectedItem
   tree = [string]$tree.SelectedNode.Text; treeExpanded = [bool]$parent.IsExpanded
   tab = $tabs.SelectedIndex; scrollX = -$scroll.AutoScrollPosition.X; scrollY = -$scroll.AutoScrollPosition.Y
   window = @($form.Left,$form.Top,$form.Width,$form.Height); windowState = [string]$form.WindowState
   message = $script:messageResult; picked = $script:picked; saved = $script:saved; delayed = $delayed.Text
 }
 try {
   $json = $state | ConvertTo-Json -Depth 5 -Compress
   [IO.File]::WriteAllText((Join-Path $Dir 'state.json'),$json,(New-Object System.Text.UTF8Encoding($false)))
 } catch {}
})
$form.Add_Shown({ $timer.Start() })
[System.Windows.Forms.Application]::Run($form)
$timer.Stop()
