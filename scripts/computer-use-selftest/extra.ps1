param([string]$Dir,[string]$Title)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ExtraDpi {
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] public static extern IntPtr SetForegroundWindow(IntPtr h);
}
"@
try{[void][ExtraDpi]::SetProcessDpiAwarenessContext([IntPtr](-4))}catch{}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$editor=New-Object System.Windows.Forms.Form
$editor.Text=$Title+' editor'
$editor.StartPosition='Manual'
$editor.AutoScaleMode='None'
$editor.SetBounds(40,770,850,200)
$editor.TopMost=$true
$box=New-Object System.Windows.Forms.TextBox
$box.Multiline=$true
$box.Dock='Fill'
$box.AccessibleName='Second editor'
$editor.Controls.Add($box)

$canvas=New-Object System.Windows.Forms.Form
$canvas.Text=$Title+' canvas'
$canvas.StartPosition='Manual'
$canvas.AutoScaleMode='None'
$canvas.FormBorderStyle='None'
$canvas.SetBounds(40,780,850,190)
$canvas.TopMost=$true
$canvas.BackColor=[Drawing.Color]::DarkSlateBlue
$canvas.AccessibleRole=[Windows.Forms.AccessibleRole]::Pane

$script:clicks=0
$script:drags=0
$script:down=$false
$script:moved=0
$script:text=''
$canvas.Add_MouseDown({param($s,$e);$script:down=$true;$script:moved=0})
$canvas.Add_MouseMove({param($s,$e);if($script:down){$script:moved++}})
$canvas.Add_MouseUp({param($s,$e);
 if($script:down){if($script:moved -ge 3){$script:drags++}else{$script:clicks++}}
 $script:down=$false
 $canvas.Invalidate()
})
$canvas.Add_Paint({param($s,$e);
 $e.Graphics.FillEllipse([Drawing.Brushes]::Orange,60,60,70,70)
 $e.Graphics.DrawString(('Clicks '+$script:clicks+' Drags '+$script:drags),$canvas.Font,[Drawing.Brushes]::White,200,70)
})
$canvas.Add_KeyPress({param($s,$e);$script:text+=[string]$e.KeyChar})

$timer=New-Object System.Windows.Forms.Timer
$timer.Interval=80
$timer.Add_Tick({
 $file=Join-Path $Dir 'extra-command.txt'
 if(Test-Path $file){
   try{
    $c=[IO.File]::ReadAllText($file).Trim()
    Remove-Item $file -Force
    if($c -eq 'canvas'){$canvas.Show();$canvas.BringToFront()}
    elseif($c -eq 'editor'){$canvas.Hide();$editor.Show();$editor.Activate();[void][ExtraDpi]::SetForegroundWindow($editor.Handle)}
   }catch{}
 }
 $state=[ordered]@{
  editor=$editor.Handle.ToInt64();canvas=$canvas.Handle.ToInt64()
  editorText=$box.Text;clicks=$script:clicks;drags=$script:drags;canvasText=$script:text
  visible=$canvas.Visible
  foreground=[string][Windows.Forms.Form]::ActiveForm
 }
 try{[IO.File]::WriteAllText((Join-Path $Dir 'extra-state.json'),($state|ConvertTo-Json -Compress),(New-Object Text.UTF8Encoding($false)))}catch{}
})
$editor.Add_Shown({$timer.Start()})
[Windows.Forms.Application]::Run($editor)
