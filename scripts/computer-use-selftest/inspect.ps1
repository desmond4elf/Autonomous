
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class TestWin {
 public delegate bool EnumProc(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint f);
 [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h,uint f);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int ht,uint flags);
 [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="PostMessageW")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k);
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW")] public static extern IntPtr SendMessageTimeout(IntPtr h,uint m,IntPtr w,StringBuilder l,uint f,uint t,out IntPtr result);
 [StructLayout(LayoutKind.Sequential)] public struct POINT {public int X,Y;}
 [StructLayout(LayoutKind.Sequential)] public struct RECT {public int L,T,R,B;}
 public static string B(string s){return Convert.ToBase64String(Encoding.UTF8.GetBytes(s));}
 public static string Info(IntPtr h){
   if(h==IntPtr.Zero)return "{}";
   var t=new StringBuilder(1024);var c=new StringBuilder(256);uint p;
   GetWindowText(h,t,t.Capacity);GetClassName(h,c,c.Capacity);GetWindowThreadProcessId(h,out p);
   RECT r;GetWindowRect(h,out r);
   IntPtr root=GetAncestor(h,2);
   return "{\"h\":"+h.ToInt64()+",\"root\":"+root.ToInt64()+",\"owner\":"+GetWindow(root,4).ToInt64()+",\"pid\":"+p+",\"visible\":"+(IsWindowVisible(h)?"true":"false")+",\"title\":\""+B(t.ToString())+"\",\"class\":\""+B(c.ToString())+"\",\"rect\":["+r.L+","+r.T+","+r.R+","+r.B+"]}";
 }
 public static string List(){
   var a=new List<string>();
   EnumWindows(delegate(IntPtr h,IntPtr l){if(IsWindowVisible(h))a.Add(Info(h));return true;},IntPtr.Zero);
   return "["+String.Join(",",a.ToArray())+"]";
 }
 public static string Text(IntPtr root){
   
   List<IntPtr> all=new List<IntPtr>();all.Add(root);
   EnumChildWindows(root,delegate(IntPtr h,IntPtr l){all.Add(h);return true;},IntPtr.Zero);
   foreach(IntPtr h in all){
     var c=new StringBuilder(256);GetClassName(h,c,c.Capacity);
     string cls=c.ToString();
     if(cls.IndexOf("Edit",StringComparison.OrdinalIgnoreCase)>=0){
       var s=new StringBuilder(32768);IntPtr r;
       SendMessageTimeout(h,0x000D,new IntPtr(s.Capacity),s,2,1000,out r);
       RECT q;GetWindowRect(h,out q);
       return "{\"text\":\""+B(s.ToString())+"\",\"x\":"+((q.L+q.R)/2)+",\"y\":"+((q.T+q.B)/2)+",\"h\":"+h.ToInt64()+"}";
     }
   }
   return "{}";
 }
}
"@
[void][TestWin]::SetProcessDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName System.Windows.Forms
while($true){
 $line=[Console]::In.ReadLine()
 if($null -eq $line -or $line -eq 'QUIT'){break}
 try{
  $p=$line.Split(' ')
  switch($p[0]){
   'LIST' {[Console]::Out.WriteLine([TestWin]::List())}
   'FG' {[Console]::Out.WriteLine([TestWin]::Info([TestWin]::GetForegroundWindow()))}
   'AT' {$pt=New-Object TestWin+POINT;$pt.X=[int]$p[1];$pt.Y=[int]$p[2];[Console]::Out.WriteLine([TestWin]::Info([TestWin]::WindowFromPoint($pt)))}
   'TEXT' {[Console]::Out.WriteLine([TestWin]::Text([IntPtr][long]$p[1]))}
   'TOP' {[void][TestWin]::SetWindowPos([IntPtr][long]$p[1],[IntPtr](-1),[int]$p[2],[int]$p[3],[int]$p[4],[int]$p[5],0x0040);[Console]::Out.WriteLine('OK')}
   'KEYS' {$a=@();foreach($k in @(1,2,4,16,17,18,91,92)){if(([TestWin]::GetAsyncKeyState($k) -band 0x8000) -ne 0){$a+=$k}};[Console]::Out.WriteLine((ConvertTo-Json -InputObject @($a) -Compress))}
   'CLIPSAVE' {
     $script:saved=[System.Windows.Forms.Clipboard]::GetDataObject()
     $script:savedData=New-Object System.Windows.Forms.DataObject
     if($script:saved){foreach($f in $script:saved.GetFormats($false)){try{$v=$script:saved.GetData($f);if($null -ne $v){$script:savedData.SetData($f,$v)}}catch{}}}
     [Console]::Out.WriteLine('OK')
   }
   'CLIPSET' {[System.Windows.Forms.Clipboard]::SetText([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1])));[Console]::Out.WriteLine('OK')}
   'CLIPGET' {[Console]::Out.WriteLine([TestWin]::B([System.Windows.Forms.Clipboard]::GetText()))}
   'CLIPRESTORE' {
     if($script:savedData.GetFormats().Length -gt 0){[System.Windows.Forms.Clipboard]::SetDataObject($script:savedData,$true)}else{[System.Windows.Forms.Clipboard]::Clear()}
     [Console]::Out.WriteLine('OK')
   }
   default {[Console]::Out.WriteLine('ERR unknown')}
  }
 }catch{[Console]::Out.WriteLine('ERR '+$_.Exception.Message.Replace([char]10,' ').Replace([char]13,' '))}
 [Console]::Out.Flush()
}
