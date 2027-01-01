$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class WinInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern short VkKeyScan(char ch);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct HARDWAREINPUT {
    public uint uMsg; public ushort wParamL; public ushort wParamH;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion U;
  }

  // Coordinates are physical pixels only when the process is DPI aware, so opt in first.
  public static void EnableDpi() {
    try {
      if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware();
    } catch (Exception) {
      try { SetProcessDPIAware(); } catch (Exception) { }
    }
  }

  public static string ReleaseAll() {
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    mouse_event(0x0010, 0, 0, 0, UIntPtr.Zero);
    mouse_event(0x0040, 0, 0, 0, UIntPtr.Zero);
    ushort[] mods = { 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C };
    foreach (ushort vk in mods) KeyEvent(vk, IsExtended(vk), true);
    return "OK";
  }

  public static string ScreenSize() {
    return GetSystemMetrics(0).ToString() + " " + GetSystemMetrics(1).ToString();
  }

  public static string Position() {
    POINT p;
    if (!GetCursorPos(out p)) return "ERR Windows could not move the pointer. The desktop may be locked.";
    return p.X.ToString() + " " + p.Y.ToString();
  }

  static double Ease(double t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.Pow(-2 * t + 2, 3) / 2;
  }

  static uint MouseInputEvent(uint flags, int dx, int dy) {
    INPUT input=new INPUT();
    input.type=0;
    input.U.mi.dx=dx;
    input.U.mi.dy=dy;
    input.U.mi.dwFlags=flags;
    return SendInput(1,new INPUT[] { input },Marshal.SizeOf(typeof(INPUT)));
  }

  static int Normalize(int offset,int size) {
    return Math.Max(0,Math.Min(65535,(int)Math.Floor((offset+0.5)*65536.0/Math.Max(1,size))));
  }

  static void MouseButton(uint flags, int x, int y) {
    int left=GetSystemMetrics(76),top=GetSystemMetrics(77);
    int width=Math.Max(1,GetSystemMetrics(78)),height=Math.Max(1,GetSystemMetrics(79));
    uint sent=MouseInputEvent(flags|0x8000|0x4000,Normalize(x-left,width),Normalize(y-top,height));
    if(sent==0) {
      // Try once more so that a button is never left pressed.
      sent=MouseInputEvent(flags,0,0);
      if(sent==0 && (flags & (0x0002|0x0008|0x0020))!=0)
        throw new InvalidOperationException("Windows could not send the pointer input. The desktop may be locked.");
    }
  }

  // A short glide before a click or drag. Every movement generates a mouse-move message.
  static void GlideTo(int x, int y, int durationMs) {
    POINT from;
    if (!GetCursorPos(out from)) { AbsoluteMove(x, y); return; }
    double dx = x - from.X;
    double dy = y - from.Y;
    double dist = Math.Sqrt(dx * dx + dy * dy);
    if (dist >= 40) {
      AbsoluteMove((int)Math.Round(from.X + dx * 0.5), (int)Math.Round(from.Y + dy * 0.5));
      Thread.Sleep(10);
      AbsoluteMove((int)Math.Round(from.X + dx * 0.85), (int)Math.Round(from.Y + dy * 0.85));
      Thread.Sleep(10);
    }
    AbsoluteMove(x, y);
  }

  public static string Move(int x, int y) {
    GlideTo(x, y, 0);
    return "OK";
  }

  // Moves through a list of points "x1 y1 x2 y2 ..." with continuous motion.
  // Total time grows with path length (0.3 s to 6 s).
  public static string MovePath(string points) {
    string[] parts = points.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
    if (parts.Length < 2 || parts.Length % 2 != 0) return "ERR path";
    int count = parts.Length / 2;
    POINT cur;
    GetCursorPos(out cur);
    double total = 0;
    int px = cur.X, py = cur.Y;
    for (int i = 0; i < count; i++) {
      int x = int.Parse(parts[i * 2]);
      int y = int.Parse(parts[i * 2 + 1]);
      total += Math.Sqrt((double)(x - px) * (x - px) + (double)(y - py) * (y - py));
      px = x; py = y;
    }
    double totalMs = Math.Min(6000, Math.Max(300, total * 0.6));
    for (int i = 0; i < count; i++) {
      int x = int.Parse(parts[i * 2]);
      int y = int.Parse(parts[i * 2 + 1]);
      GetCursorPos(out cur);
      double seg = Math.Sqrt((double)(x - cur.X) * (x - cur.X) + (double)(y - cur.Y) * (y - cur.Y));
      if (seg < 1.5) { AbsoluteMove(x, y); continue; }
      int ms = total > 0 ? (int)Math.Round(totalMs * seg / total) : 0;
      int steps = Math.Max(1, ms / 8);
      int delay = Math.Max(1, ms / steps);
      for (int k = 1; k <= steps; k++) {
        double t = (double)k / steps;
        AbsoluteMove((int)Math.Round(cur.X + (x - cur.X) * t), (int)Math.Round(cur.Y + (y - cur.Y) * t));
        if (delay > 0) Thread.Sleep(delay);
      }
      AbsoluteMove(x, y);
    }
    return "OK";
  }

  static void ButtonFlags(string button, out uint down, out uint up) {
    down = 0x0002; up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    else if (button == "middle") { down = 0x0020; up = 0x0040; }
  }

  public static string Click(int x, int y, string button, int count) {
    string blocked=CheckDesktop(x,y,true); if(blocked!="OK") return blocked;
    try {
      PrepareRealPoint(x,y);
      GlideTo(x, y, 0);
      AbsoluteMove(x, y);
      Thread.Sleep(25);
      RememberReal(x,y);
      lastReceived = ActualAt(x,y);
      uint down, up;
      ButtonFlags(button, out down, out up);
      if (count < 1) count = 1;
      if (count > 3) count = 3;
      for (int i = 0; i < count; i++) {
        try {
          MouseButton(down, x, y);
          Thread.Sleep(50);
        }
        finally { MouseButton(up, x, y); }
        if (i + 1 < count) Thread.Sleep(50);
      }
      Thread.Sleep(30);
      return "OK";
    } finally { RestoreOverlays(); }
  }

  public static string Drag(int x1, int y1, int x2, int y2) {
    string blocked=CheckDesktop(x1,y1,true); if(blocked!="OK") return blocked;
    blocked=CheckDesktop(x2,y2,true); if(blocked!="OK") return blocked;
    try {
      PrepareRealPoint(x1,y1);
      PrepareRealPoint(x2,y2);
      GlideTo(x1, y1, 0);
      AbsoluteMove(x1, y1);
      Thread.Sleep(80);
      RememberReal(x1,y1);
      lastReceived = ActualAt(x1,y1);
      IntPtr before = TopAt(x2,y2);
      int releaseX=x1, releaseY=y1;
      try {
        MouseButton(0x0002, x1, y1);
        Thread.Sleep(180);
        double dragDist = Math.Sqrt((double)(x2 - x1) * (x2 - x1) + (double)(y2 - y1) * (y2 - y1));
        int steps = Math.Max(20, Math.Min(60, (int)(dragDist / 10)));
        // Cross the application's drag threshold with a small first movement.
        double first = Math.Min(1.0, 6.0/Math.Max(1.0,dragDist));
        releaseX=x1+(int)Math.Round((x2-x1)*first);
        releaseY=y1+(int)Math.Round((y2-y1)*first);
        AbsoluteMove(releaseX,releaseY);
        Thread.Sleep(60);
        for (int i = 1; i <= steps; i++) {
          double e = Ease((double)i / steps);
          releaseX=(int)Math.Round(x1 + (x2 - x1) * e);
          releaseY=(int)Math.Round(y1 + (y2 - y1) * e);
          AbsoluteMove(releaseX, releaseY);
          Thread.Sleep(20);
        }
        AbsoluteMove(x2, y2);
        Thread.Sleep(100);
        AbsoluteMove(x2, y2);
        Thread.Sleep(120);
        RememberReal(x2, y2);
      } finally {
        MouseButton(0x0004, releaseX, releaseY);
        Thread.Sleep(100);
      }
      IntPtr now = TopAt(x2,y2);
      if (before != IntPtr.Zero && now != before) return "DRAG_WINDOW_CHANGED";
      return "OK";
    } finally { RestoreOverlays(); }
  }

  public static string DragPath(int[] c) {
    if(c.Length < 4 || c.Length % 2 != 0) return "ERR invalid drag path";
    for(int i=0;i<c.Length;i+=2){
      string blocked=CheckDesktop(c[i],c[i+1],true); if(blocked!="OK") return blocked;
    }
    int x1=c[0], y1=c[1], x2=c[c.Length-2], y2=c[c.Length-1];
    try {
      PrepareRealPoint(x1,y1);
      PrepareRealPoint(x2,y2);
      GlideTo(x1,y1,0);
      AbsoluteMove(x1,y1);
      Thread.Sleep(80);
      RememberReal(x1,y1);
      lastReceived=ActualAt(x1,y1);
      IntPtr before=TopAt(x2,y2);
      int releaseX=x1, releaseY=y1;
      try {
        MouseButton(0x0002,x1,y1);
        Thread.Sleep(180);
        int segments=c.Length/2-1;
        for(int j=2;j<c.Length;j+=2){
          int ax=c[j-2], ay=c[j-1], bx=c[j], by=c[j+1];
          double dist=Math.Sqrt((double)(bx-ax)*(bx-ax)+(double)(by-ay)*(by-ay));
          int steps=Math.Max(3,Math.Min(Math.Max(3,60/segments),(int)(dist/10)));
          for(int i=1;i<=steps;i++){
            double e=Ease((double)i/steps);
            releaseX=(int)Math.Round(ax+(bx-ax)*e);
            releaseY=(int)Math.Round(ay+(by-ay)*e);
            AbsoluteMove(releaseX,releaseY);
            Thread.Sleep(20);
          }
        }
        AbsoluteMove(x2,y2);
        Thread.Sleep(120);
        RememberReal(x2,y2);
      } finally {
        MouseButton(0x0004,releaseX,releaseY);
        Thread.Sleep(100);
      }
      IntPtr now=TopAt(x2,y2);
      if(before!=IntPtr.Zero && now!=before) return "DRAG_WINDOW_CHANGED";
      return "OK";
    } finally { RestoreOverlays(); }
  }

  // dx/dy are wheel notches; positive dy scrolls down, positive dx scrolls right.
  public static string Scroll(int x, int y, int dx, int dy) {
    string blocked=CheckDesktop(x,y,true); if(blocked!="OK") return blocked;
    GlideTo(x, y, 0);
    Thread.Sleep(30);
    int vertical = Math.Abs(dy) > 50 ? 50 : Math.Abs(dy);
    for (int i = 0; i < vertical; i++) {
      mouse_event(0x0800, 0, 0, unchecked((uint)(dy > 0 ? -120 : 120)), UIntPtr.Zero);
      Thread.Sleep(8);
    }
    int horizontal = Math.Abs(dx) > 50 ? 50 : Math.Abs(dx);
    IntPtr forms = horizontal > 0 ? ScrollTarget(TargetAt(x,y), true, true) : IntPtr.Zero;
    for (int i = 0; i < horizontal; i++) {
      if (forms != IntPtr.Zero) {
        IntPtr result;
        SendMessageTimeout(forms, 0x0114, new IntPtr(dx > 0 ? 1 : 0), IntPtr.Zero, 2, 200, out result);
      } else mouse_event(0x1000, 0, 0, unchecked((uint)(dx > 0 ? 120 : -120)), UIntPtr.Zero);
      Thread.Sleep(8);
    }
    if (forms != IntPtr.Zero) {
      IntPtr result;
      SendMessageTimeout(forms, 0x0114, new IntPtr(8), IntPtr.Zero, 2, 200, out result);
    }
    return "OK";
  }

  public static string TypeText(string text) {
    int size = Marshal.SizeOf(typeof(INPUT));
    foreach (char c in text) {
      if (c == '\r') continue;
      uint sent;
      if (c == '\n') sent = TapVk(0x0D, false, size);
      else if (c == '\t') sent = TapVk(0x09, false, size);
      else sent = TapUnicode(c, size);
      if (sent != 2) return "ERR Windows blocked the typed text. Check whether the target requires administrator rights, and check the field before typing again.";
      // Keep non-ASCII input paced so the receiving app does not mix up characters.
      Thread.Sleep(c > 127 ? 15 : 2);
    }
    return "OK";
  }

  static uint TapVk(ushort vk, bool extended, int size) {
    INPUT[] inputs = new INPUT[2];
    uint ext = extended ? 0x0001u : 0u;
    inputs[0].type = 1;
    inputs[0].U.ki.wVk = vk;
    inputs[0].U.ki.wScan = (ushort)MapVirtualKey(vk, 0);
    inputs[0].U.ki.dwFlags = ext;
    inputs[1].type = 1;
    inputs[1].U.ki.wVk = vk;
    inputs[1].U.ki.wScan = (ushort)MapVirtualKey(vk, 0);
    inputs[1].U.ki.dwFlags = ext | 0x0002;
    return SendInput(2, inputs, size);
  }

  static uint TapUnicode(char c, int size) {
    INPUT[] inputs = new INPUT[2];
    inputs[0].type = 1;
    inputs[0].U.ki.wScan = c;
    inputs[0].U.ki.dwFlags = 0x0004;
    inputs[1].type = 1;
    inputs[1].U.ki.wScan = c;
    inputs[1].U.ki.dwFlags = 0x0004 | 0x0002;
    if (c > 127) {
      uint down = SendInput(1, new INPUT[] { inputs[0] }, size);
      if (down != 1) return down;
      Thread.Sleep(10);
      return down + SendInput(1, new INPUT[] { inputs[1] }, size);
    }
    return SendInput(2, inputs, size);
  }

  static uint KeyEvent(ushort vk, bool extended, bool up) {
    INPUT[] inputs = new INPUT[1];
    inputs[0].type = 1;
    inputs[0].U.ki.wVk = vk;
    inputs[0].U.ki.wScan = (ushort)MapVirtualKey(vk, 0);
    inputs[0].U.ki.dwFlags = (extended ? 0x0001u : 0u) | (up ? 0x0002u : 0u);
    return SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
  }

  static Dictionary<string, ushort> named = BuildNamed();
  static Dictionary<string, ushort> BuildNamed() {
    Dictionary<string, ushort> d = new Dictionary<string, ushort>();
    d["enter"] = 0x0D; d["return"] = 0x0D; d["esc"] = 0x1B; d["escape"] = 0x1B; d["tab"] = 0x09;
    d["space"] = 0x20; d["backspace"] = 0x08; d["back"] = 0x08; d["delete"] = 0x2E; d["del"] = 0x2E;
    d["insert"] = 0x2D; d["ins"] = 0x2D; d["home"] = 0x24; d["end"] = 0x23;
    d["pageup"] = 0x21; d["pgup"] = 0x21; d["pagedown"] = 0x22; d["pgdn"] = 0x22;
    d["up"] = 0x26; d["down"] = 0x28; d["left"] = 0x25; d["right"] = 0x27;
    d["capslock"] = 0x14; d["printscreen"] = 0x2C; d["menu"] = 0x5D; d["apps"] = 0x5D;
    d["arrowup"] = 0x26; d["arrowdown"] = 0x28; d["arrowleft"] = 0x25; d["arrowright"] = 0x27;
    d["return"] = 0x0D; d["spacebar"] = 0x20; d["bksp"] = 0x08; d["prtsc"] = 0x2C;
    d["equals"] = 0xBB; d["semicolon"] = 0xBA; d["quote"] = 0xDE; d["backslash"] = 0xDC;
    d["plus"] = 0xBB; d["minus"] = 0xBD; d["comma"] = 0xBC; d["period"] = 0xBE; d["slash"] = 0xBF;
    for (int i = 1; i <= 24; i++) d["f" + i.ToString()] = (ushort)(0x6F + i);
    return d;
  }

  static bool IsExtended(ushort vk) {
    return vk == 0x2E || vk == 0x2D || vk == 0x24 || vk == 0x23 || vk == 0x21 || vk == 0x22 ||
           vk == 0x26 || vk == 0x28 || vk == 0x25 || vk == 0x27 || vk == 0x5D || vk == 0x5B || vk == 0x2C;
  }

  static ushort ModifierVk(string name) {
    if (name == "ctrl" || name == "control") return 0xA2;
    if (name == "alt" || name == "option") return 0xA4;
    if (name == "shift") return 0xA0;
    if (name == "win" || name == "windows" || name == "meta" || name == "super" || name == "cmd") return 0x5B;
    return 0;
  }

  // One combo such as "ctrl+shift+t", "enter", "alt+f4", "win".
  public static string Key(string combo) {
    string[] parts = combo.Trim().ToLowerInvariant().Split('+');
    List<ushort> mods = new List<ushort>();
    ushort key = 0;
    string keyName = "";
    for (int i = 0; i < parts.Length; i++) {
      string p = parts[i].Trim();
      if (p.Length == 0) continue;
      ushort m = ModifierVk(p);
      if (m != 0) { if (!mods.Contains(m)) mods.Add(m); continue; }
      keyName = p;
    }
    if (combo.Trim() == "+" || combo.Trim().EndsWith("++")) keyName = "+";
    if (keyName.Length > 0) {
      if (named.ContainsKey(keyName)) {
        key = named[keyName];
      } else if (keyName.Length == 1 && keyName[0] >= 'a' && keyName[0] <= 'z') {
        // Virtual-key codes for letters are layout independent (VkKeyScan fails or differs on Persian layouts).
        key = (ushort)(0x41 + (keyName[0] - 'a'));
      } else if (keyName.Length == 1 && keyName[0] >= '0' && keyName[0] <= '9') {
        key = (ushort)(0x30 + (keyName[0] - '0'));
      } else if (keyName.Length == 1) {
        short scan = VkKeyScan(keyName[0]);
        if (scan == -1) return "ERR key " + keyName;
        key = (ushort)(scan & 0xFF);
        if (((scan >> 8) & 1) != 0 && !mods.Contains(0xA0)) mods.Add(0xA0);
      } else {
        return "ERR key " + keyName;
      }
    } else if (mods.Count == 0) {
      return "ERR No valid key was given. Use a key such as enter or ctrl+a.";
    }
    try {
      for (int i = 0; i < mods.Count; i++) KeyEvent(mods[i], IsExtended(mods[i]), false);
      Thread.Sleep(15);
      if (key != 0) {
        KeyEvent(key, IsExtended(key), false);
        Thread.Sleep(15);
        KeyEvent(key, IsExtended(key), true);
      }
      Thread.Sleep(15);
    } finally {
      // Always release modifiers, even if a later step fails, so none stays stuck.
      for (int i = mods.Count - 1; i >= 0; i--) KeyEvent(mods[i], IsExtended(mods[i]), true);
    }
    return "OK";
  }
  // ---- Background (virtual) input: messages posted straight to the window under a point. ----
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hWnd, ref POINT p);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder name, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="PostMessageW")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr lParam);
  delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  static IntPtr lastBackgroundTarget = IntPtr.Zero;

  static string ClassOf(IntPtr h) {
    StringBuilder sb = new StringBuilder(256);
    GetClassName(h, sb, sb.Capacity);
    return sb.ToString();
  }

  static IntPtr FindChildByClass(IntPtr root, string className) {
    IntPtr found = IntPtr.Zero;
    EnumProc cb = delegate(IntPtr h, IntPtr l) {
      if (ClassOf(h) == className) { found = h; return false; }
      return true;
    };
    EnumChildWindows(root, cb, IntPtr.Zero);
    GC.KeepAlive(cb);
    return found;
  }

  /** Deepest window at the screen point; Chromium gets its render widget child. */
  static IntPtr TargetAt(int x, int y) {
    POINT p; p.X = x; p.Y = y;
    IntPtr h = WindowFromPoint(p);
    if (h == IntPtr.Zero || ClickThrough(Root(h))) {
      IntPtr candidate = TopAt(x, y);
      if (candidate != IntPtr.Zero) h = candidate;
    }
    if (h == IntPtr.Zero) return IntPtr.Zero;
    IntPtr top = GetAncestor(h, 2);
    if (top == IntPtr.Zero) top = h;
    string topClass = ClassOf(top);
    if (topClass.StartsWith("Chrome_WidgetWin")) {
      IntPtr render = IntPtr.Zero;
      EnumProc cb = delegate(IntPtr c, IntPtr l) {
        RECT r;
        if (IsWindowVisible(c) && ClassOf(c) == "Chrome_RenderWidgetHostHWND" && GetWindowRect(c, out r) &&
            x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom) { render = c; return false; }
        return true;
      };
      EnumChildWindows(top, cb, IntPtr.Zero);
      GC.KeepAlive(cb);
      if (render != IntPtr.Zero) return render;
    }
    return h;
  }

  static IntPtr MakeLParam(int x, int y) {
    return new IntPtr(((y & 0xFFFF) << 16) | (x & 0xFFFF));
  }

  static bool ClientPoint(IntPtr h, int x, int y, out POINT c) {
    c = new POINT(); c.X = x; c.Y = y;
    return ScreenToClient(h, ref c);
  }

  public static string BackgroundClick(int x, int y, string button, int count) {
    IntPtr h = TargetAt(x, y);
    if (h == IntPtr.Zero) return "ERR There is no window at that point. Observe the screen again and choose a visible target.";
    POINT c;
    if (!ClientPoint(h, x, y, out c)) return "ERR client";
    lastBackgroundTarget = h; lastTargetX = x; lastTargetY = y;
    uint down = 0x0201, up = 0x0202, dbl = 0x0203, mk = 0x0001;
    if (button == "right") { down = 0x0204; up = 0x0205; dbl = 0x0206; mk = 0x0002; }
    else if (button == "middle") { down = 0x0207; up = 0x0208; dbl = 0x0209; mk = 0x0010; }
    IntPtr lp = MakeLParam(c.X, c.Y);
    PostMessage(h, 0x0200, IntPtr.Zero, lp);
    count = Math.Max(1, Math.Min(3, count));
    for (int i = 0; i < count; i++) {
      PostMessage(h, i == 0 ? down : dbl, new IntPtr(mk), lp);
      Thread.Sleep(30);
      PostMessage(h, up, IntPtr.Zero, lp);
      if (i + 1 < count) Thread.Sleep(60);
    }
    return "OK";
  }

  public static string BackgroundMove(int x, int y) {
    IntPtr h = TargetAt(x, y);
    if (h == IntPtr.Zero) return "ERR There is no window at that point. Observe the screen again and choose a visible target.";
    POINT c;
    if (!ClientPoint(h, x, y, out c)) return "ERR client";
    PostMessage(h, 0x0200, IntPtr.Zero, MakeLParam(c.X, c.Y));
    return "OK";
  }

  public static string BackgroundDrag(int x1, int y1, int x2, int y2) {
    IntPtr h = TargetAt(x1, y1);
    if (h == IntPtr.Zero) return "ERR There is no window at that point. Observe the screen again and choose a visible target.";
    POINT a, b;
    if (!ClientPoint(h, x1, y1, out a)) return "ERR client";
    lastBackgroundTarget = h;
    PostMessage(h, 0x0200, IntPtr.Zero, MakeLParam(a.X, a.Y));
    PostMessage(h, 0x0201, new IntPtr(1), MakeLParam(a.X, a.Y));
    Thread.Sleep(80);
    try {
      int steps = 16;
      for (int i = 1; i <= steps; i++) {
        int sx = x1 + (x2 - x1) * i / steps;
        int sy = y1 + (y2 - y1) * i / steps;
        ClientPoint(h, sx, sy, out b);
        PostMessage(h, 0x0200, new IntPtr(1), MakeLParam(b.X, b.Y));
        Thread.Sleep(20);
      }
    } finally {
      ClientPoint(h, x2, y2, out b);
      PostMessage(h, 0x0202, IntPtr.Zero, MakeLParam(b.X, b.Y));
    }
    return "OK";
  }

  public static string BackgroundScroll(int x, int y, int dx, int dy) {
    IntPtr h = TargetAt(x, y);
    if (h == IntPtr.Zero) return "ERR There is no window at that point. Observe the screen again and choose a visible target.";
    if (!IsChromium(h)) h = ScrollTarget(h, dy == 0 && dx != 0, false);
    // Wheel messages use screen coordinates in lParam.
    int notches = Math.Min(50, Math.Abs(dy));
    for (int i = 0; i < notches; i++) {
      int delta = dy > 0 ? -120 : 120;
      PostMessage(h, 0x020A, new IntPtr(delta << 16), MakeLParam(x, y));
      Thread.Sleep(10);
    }
    notches = Math.Min(50, Math.Abs(dx));
    for (int i = 0; i < notches; i++) {
      int delta = dx > 0 ? 120 : -120;
      if (ClassOf(h).StartsWith("WindowsForms10.")) {
        IntPtr result;
        SendMessageTimeout(h, 0x0114, new IntPtr(dx > 0 ? 1 : 0), IntPtr.Zero, 2, 200, out result);
      } else PostMessage(h, 0x020E, new IntPtr(delta << 16), MakeLParam(x, y));
      Thread.Sleep(10);
    }
    return "OK";
  }

  static IntPtr KeyboardTarget() {
    if (lastBackgroundTarget != IntPtr.Zero && IsWindow(lastBackgroundTarget)) return lastBackgroundTarget;
    IntPtr fg = GetForegroundWindow();
    return fg == IntPtr.Zero ? fg : DefaultChild(fg);
  }

  public static string BackgroundType(string text) {
    IntPtr h = KeyboardTarget();
    if (h == IntPtr.Zero) return "ERR No target window for this input. Click the target field first, then type.";
    foreach (char ch in text) {
      if (ch == '\r') continue;
      if (ch == '\n') {
        PostMessage(h, 0x0102, new IntPtr(0x0D), new IntPtr(1));
        continue;
      }
      PostMessage(h, 0x0102, new IntPtr(ch), IntPtr.Zero);
      Thread.Sleep(5);
    }
    return "OK";
  }

  public static string BackgroundKey(string combo) {
    IntPtr h = KeyboardTarget();
    if (h == IntPtr.Zero) return "ERR No target window for this input. Click the target field first, then type.";
    string[] parts = combo.Trim().ToLowerInvariant().Split('+');
    List<ushort> mods = new List<ushort>();
    ushort key = 0;
    string keyName = "";
    foreach (string raw in parts) {
      string p = raw.Trim();
      if (p.Length == 0) continue;
      ushort m = ModifierVk(p);
      if (m != 0) { if (!mods.Contains(m)) mods.Add(m); continue; }
      keyName = p;
    }
    if (keyName.Length > 0) {
      if (named.ContainsKey(keyName)) key = named[keyName];
      else if (keyName.Length == 1 && keyName[0] >= 'a' && keyName[0] <= 'z') key = (ushort)(0x41 + (keyName[0] - 'a'));
      else if (keyName.Length == 1 && keyName[0] >= '0' && keyName[0] <= '9') key = (ushort)(0x30 + (keyName[0] - '0'));
      else if (keyName.Length == 1) {
        short scan = VkKeyScan(keyName[0]);
        if (scan == -1) return "ERR key " + keyName;
        key = (ushort)(scan & 0xFF);
      } else return "ERR key " + keyName;
    }
    foreach (ushort m in mods) PostMessage(h, 0x0100, new IntPtr(m), IntPtr.Zero);
    if (key != 0) {
      PostMessage(h, 0x0100, new IntPtr(key), IntPtr.Zero);
      Thread.Sleep(15);
      PostMessage(h, 0x0101, new IntPtr(key), IntPtr.Zero);
    }
    for (int i = mods.Count - 1; i >= 0; i--) PostMessage(h, 0x0101, new IntPtr(mods[i]), IntPtr.Zero);
    return "OK";
  }

  /** Foreground top-level window: handle, pid, rect and title (title base64 to keep one line). */
  public static string ForegroundInfo() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return "NONE";
    RECT r;
    GetWindowRect(h, out r);
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    StringBuilder sb = new StringBuilder(512);
    GetWindowText(h, sb, sb.Capacity);
    string title = Convert.ToBase64String(Encoding.UTF8.GetBytes(sb.ToString()));
    return h.ToInt64() + " " + pid + " " + r.Left + " " + r.Top + " " + (r.Right - r.Left) + " " + (r.Bottom - r.Top) + " " + title;
  }


  // ---- Window discovery and management ----
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr64(IntPtr h, int index);
  [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr h, out uint key, out byte alpha, out uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW")] static extern IntPtr SendTextTimeout(IntPtr h, uint msg, IntPtr w, string l, uint flags, uint timeout, out IntPtr result);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int cls, out TOKEN_ELEVATION info, int len, out int returned);
  [StructLayout(LayoutKind.Sequential)] public struct TOKEN_ELEVATION { public int Elevated; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
    public int cbSize; public uint flags; public IntPtr hwndActive; public IntPtr hwndFocus;
    public IntPtr hwndCapture; public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret;
    public RECT rcCaret;
  }

  static long ExtStyle(IntPtr h) {
    if (IntPtr.Size == 8) return GetWindowLongPtr64(h, -20).ToInt64();
    return GetWindowLong(h, -20);
  }
  static IntPtr Root(IntPtr h) {
    if (h == IntPtr.Zero) return IntPtr.Zero;
    IntPtr r = GetAncestor(h, 2);
    return r == IntPtr.Zero ? h : r;
  }
  static string Title(IntPtr h) {
    StringBuilder sb = new StringBuilder(1024);
    GetWindowText(h, sb, sb.Capacity);
    return sb.ToString();
  }
  static string Enc(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s ?? "")); }
  static bool ClickThrough(IntPtr h) {
    long ex = ExtStyle(h);
    if ((ex & 0x20) != 0 && ((ex & 0x80000) != 0 || (ex & 0x8) != 0)) return true;
    if ((ex & 0x80000) != 0) {
      uint key, flags; byte alpha;
      if (GetLayeredWindowAttributes(h, out key, out alpha, out flags) && (flags & 2) != 0 && alpha == 0) return true;
    }
    return false;
  }
  static bool Cloaked(IntPtr h) {
    try { int v; return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; } catch { return false; }
  }
  [StructLayout(LayoutKind.Sequential)] struct FR { public int Left, Top, Right, Bottom; }
  [DllImport("dwmapi.dll", EntryPoint="DwmGetWindowAttribute")] static extern int DwmGetFrameRect(IntPtr h, int attr, out FR r, int size);
  // Visible bounds without the invisible resize border; physical pixels for a per-monitor-DPI-aware process.
  static bool FrameRect(IntPtr h, out RECT r) {
    FR f;
    try {
      if (DwmGetFrameRect(h, 9, out f, 16) == 0 && f.Right > f.Left && f.Bottom > f.Top) {
        r.Left = f.Left; r.Top = f.Top; r.Right = f.Right; r.Bottom = f.Bottom;
        return true;
      }
    } catch {}
    return GetWindowRect(h, out r);
  }
  static bool OffscreenSpot(IntPtr h) {
    RECT r;
    return GetWindowRect(h, out r) && r.Left <= -30000 && r.Top <= -30000;
  }
  static bool HiddenFrame(IntPtr h) {
    return Cloaked(h) || (!IsIconic(h) && OffscreenSpot(h));
  }
  // A cloaked UWP frame can share its title with the visible frame of the same app.
  static IntPtr VisibleTwin(IntPtr h) {
    string title = Title(h);
    if (title.Length == 0) return IntPtr.Zero;
    uint pid; GetWindowThreadProcessId(h, out pid);
    IntPtr samePid = IntPtr.Zero, sameTitle = IntPtr.Zero;
    foreach (IntPtr other in TopWindows()) {
      if (other == h || HiddenFrame(other) || IsIconic(other) || Title(other) != title) continue;
      uint p; GetWindowThreadProcessId(other, out p);
      if (p == pid) { samePid = other; break; }
      if (sameTitle == IntPtr.Zero && ClassOf(other) == ClassOf(h)) sameTitle = other;
    }
    return samePid != IntPtr.Zero ? samePid : sameTitle;
  }
  static IntPtr VisibleHandle(IntPtr h) {
    if (h == IntPtr.Zero || !HiddenFrame(h)) return h;
    IntPtr twin = VisibleTwin(h);
    return twin != IntPtr.Zero ? twin : h;
  }
  static bool SameProcessElevated(IntPtr h) {
    uint pid; GetWindowThreadProcessId(Root(h), out pid);
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return false;
    try {
      IntPtr t;
      if (!OpenProcessToken(p, 8, out t)) return false;
      try {
        TOKEN_ELEVATION e; int n;
        if (!GetTokenInformation(t, 20, out e, 4, out n) || e.Elevated == 0) return false;
      } finally { CloseHandle(t); }
    } finally { CloseHandle(p); }
    IntPtr me = OpenProcess(0x1000, false, (uint)System.Diagnostics.Process.GetCurrentProcess().Id);
    if (me == IntPtr.Zero) return false;
    try {
      IntPtr t;
      if (!OpenProcessToken(me, 8, out t)) return false;
      try {
        TOKEN_ELEVATION e; int n;
        return !(GetTokenInformation(t, 20, out e, 4, out n) && e.Elevated != 0);
      } finally { CloseHandle(t); }
    } finally { CloseHandle(me); }
  }

  static List<IntPtr> TopWindows() {
    List<IntPtr> all = new List<IntPtr>();
    EnumProc cb = delegate(IntPtr h, IntPtr l) {
      if (IsWindowVisible(h) && !HiddenFrame(h)) all.Add(h);
      return true;
    };
    EnumWindows(cb, IntPtr.Zero);
    GC.KeepAlive(cb);
    return all;
  }

  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  static List<IntPtr> hiddenOverlays = new List<IntPtr>();
  static IntPtr lastReceived = IntPtr.Zero;

  static uint OwnerPid() {
    uint p;
    return uint.TryParse(Environment.GetEnvironmentVariable("EA_OWNER_PID"), out p) ? p : 0;
  }
  static bool IsOwner(IntPtr h) {
    if (h == IntPtr.Zero) return false;
    uint owner = OwnerPid();
    if (owner == 0) return false;
    uint pid; GetWindowThreadProcessId(Root(h), out pid);
    return pid == owner;
  }
  static bool IsOwnerOverlay(IntPtr h) {
    if (!IsOwner(h)) return false;
    long ex = ExtStyle(Root(h));
    return (ex & 0x80) != 0 || (ex & 0x08000000) != 0;
  }
  static IntPtr ActualAt(int x, int y) {
    return Root(WindowFromPoint(new POINT { X=x, Y=y }));
  }

  /** Put the Autonomous main window behind the other apps without activating any window. */
  public static string ClearOwner() {
    if (OwnerPid() == 0) return "OK";
    foreach (IntPtr h in TopWindows()) {
      if (!IsOwner(h) || IsOwnerOverlay(h) || IsIconic(h)) continue;
      // Only lower the main application window; leave other owned windows alone.
      if (Title(h) != "Autonomous" && Title(h) != "autonomous") continue;
      RECT r; if (!GetWindowRect(h, out r)) continue;
      // Find another application window overlapping it. If none exists, keep the main window where it is.
      bool overlaps = false;
      foreach (IntPtr other in TopWindows()) {
        if (other == h || IsOwner(other) || IsIconic(other) || ClickThrough(other)) continue;
        string cls = ClassOf(other);
        if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") continue;
        if (Title(other).Length == 0 || (ExtStyle(other) & 0x80) != 0) continue;
        RECT o; if (!GetWindowRect(other, out o)) continue;
        if (o.Left < r.Right && o.Right > r.Left && o.Top < r.Bottom && o.Bottom > r.Top) { overlaps = true; break; }
      }
      if (overlaps) SetWindowPos(h, new IntPtr(1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    }
    return "OK";
  }

  static void PrepareRealPoint(int x, int y) {
    IntPtr h = ActualAt(x, y);
    for (int i=0; i<4 && IsOwnerOverlay(h); i++) {
      if (!hiddenOverlays.Contains(h)) hiddenOverlays.Add(h);
      ShowWindow(h, 0);
      Thread.Sleep(40);
      h = ActualAt(x, y);
    }
    if (IsOwner(h) && !IsOwnerOverlay(h)) {
      ClearOwner();
      Thread.Sleep(80);
    }
  }
  static void RestoreOverlays() {
    foreach (IntPtr h in hiddenOverlays) {
      if (IsWindow(h)) ShowWindow(h, 4);
    }
    hiddenOverlays.Clear();
  }
  public static string LastReceived() {
    if (lastReceived == IntPtr.Zero) return "NONE";
    if (!IsWindow(lastReceived)) return "NONE";
    return WindowEntry(lastReceived);
  }

  static IntPtr TopAt(int x, int y) {
    foreach (IntPtr h in TopWindows()) {
      if (IsIconic(h) || ClickThrough(h) || IsOwnerOverlay(h)) continue;
      RECT r;
      if (!FrameRect(h, out r)) continue;
      if (x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom) return h;
    }
    return Root(WindowFromPoint(new POINT { X = x, Y = y }));
  }

  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr ReadTextTimeout(IntPtr h, uint msg, IntPtr w, StringBuilder l, uint flags, uint timeout, out IntPtr result);

  static string DialogText(IntPtr h) {
    StringBuilder sb=new StringBuilder(1024);
    IntPtr result;
    if(ReadTextTimeout(h,0x000D,new IntPtr(sb.Capacity),sb,2,100,out result)!=IntPtr.Zero)
      return sb.ToString().Replace('\r',' ').Replace('\n',' ').Trim();
    return Title(h).Replace('\r',' ').Replace('\n',' ').Trim();
  }
  static bool IsDialogWindow(IntPtr h) {
    if(h==IntPtr.Zero || !IsWindowVisible(h) || IsIconic(h) || IsOwner(h)) return false;
    string c=ClassOf(h);
    if(c=="#32770") return true;
    IntPtr owner=GetWindow(h,4);
    if(owner==IntPtr.Zero || IsWindowEnabled(owner)) return false;
    if(c=="#32768" || c=="ComboLBox" || c=="PopupHost" || ClickThrough(h)) return false;
    return Title(h).Length>0;
  }
  static IntPtr ActiveDialog() {
    IntPtr fg=Root(GetForegroundWindow());
    if(IsDialogWindow(fg) && IsWindowEnabled(fg)) return fg;
    uint fp=0; if(fg!=IntPtr.Zero) GetWindowThreadProcessId(fg,out fp);
    foreach(IntPtr h in TopWindows()) {
      if(!IsDialogWindow(h) || !IsWindowEnabled(h)) continue;
      IntPtr owner=GetWindow(h,4);
      if(owner!=IntPtr.Zero && !IsWindowEnabled(owner)) {
        uint p; GetWindowThreadProcessId(h,out p);
        if(p==fp || IsOwner(fg)) return h;
      }
    }
    return IntPtr.Zero;
  }
  static string RectText(RECT r) {
    return r.Left+","+r.Top+","+(r.Right-r.Left)+","+(r.Bottom-r.Top);
  }
  public static string DialogInfo() {
    IntPtr d=ActiveDialog();
    if(d==IntPtr.Zero) return "NONE";
    RECT dr; if(!FrameRect(d,out dr)) return "NONE";
    List<string> rows=new List<string>();
    rows.Add("D,"+d.ToInt64()+","+RectText(dr)+","+Enc(Title(d))+","+Enc(GetWindow(d,4).ToInt64().ToString()));
    uint dp; uint dt=GetWindowThreadProcessId(d,out dp);
    GUITHREADINFO gi=new GUITHREADINFO(); gi.cbSize=Marshal.SizeOf(typeof(GUITHREADINFO));
    GetGUIThreadInfo(dt,ref gi);
    EnumProc cb=delegate(IntPtr h,IntPtr l) {
      if(rows.Count>=25) return false;
      if(!IsWindowVisible(h)) return true;
      RECT r; if(!GetWindowRect(h,out r) || r.Right-r.Left<3 || r.Bottom-r.Top<3) return true;
      string c=ClassOf(h);
      bool edit=c=="Edit" || c.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase);
      bool combo=c=="ComboBox" || c=="ComboBoxEx32";
      bool button=c=="Button";
      bool label=c=="Static" || c=="SysLink";
      if(!edit&&!combo&&!button&&!label) return true;
      for(IntPtr p=GetParent(h);p!=IntPtr.Zero && p!=d;p=GetParent(p)) {
        string pc=ClassOf(p);
        if(pc=="SysListView32" || pc=="SysTreeView32" || pc=="DirectUIHWND" && label || pc=="ToolbarWindow32") return true;
      }
      if(edit) {
        string pc=ClassOf(GetParent(h));
        if(pc=="ComboBox" || pc=="ComboBoxEx32") return true;
      }
      if(combo && ClassOf(GetParent(h))=="ComboBoxEx32") return true;
      string value="";
      int style=GetWindowLong(h,-16);
      bool password=edit && (style&0x20)!=0;
      if(combo) {
        IntPtr child=FindChildByClass(h,"Edit");
        value=child!=IntPtr.Zero ? DialogText(child) : DialogText(h);
        if(child!=IntPtr.Zero && (GetWindowLong(child,-16)&0x20)!=0) password=true;
      } else value=DialogText(h);
      if(password) value="";
      string name=value;
      if(edit||combo) {
        name="";
        IntPtr cursor=h;
        for(int up=0;up<3 && cursor!=IntPtr.Zero && cursor!=d && name.Length==0;up++,cursor=GetParent(cursor)) {
          IntPtr prev=GetWindow(cursor,3);
          for(int n=0;prev!=IntPtr.Zero && n<3;n++,prev=GetWindow(prev,3)) {
            if(ClassOf(prev)=="Static" && IsWindowVisible(prev)) {
              name=DialogText(prev);
              if(name.Length>0) break;
            }
          }
        }
      } else value="";
      if(name.Length==0 && !edit && !combo) return true;
      bool focused=gi.hwndFocus==h || (gi.hwndFocus!=IntPtr.Zero && GetParent(gi.hwndFocus)==h) ||
        (combo && gi.hwndFocus!=IntPtr.Zero && GetParent(GetParent(gi.hwndFocus))==h);
      string role=edit?"Edit":combo?"ComboBox":button?"Button":"Text";
      if(button && ((style&15)==2 || (style&15)==3)) role="CheckBox";
      if(button && ((style&15)==4 || (style&15)==9)) role="RadioButton";
      rows.Add("C,0,"+RectText(r)+","+Enc(role)+","+Enc(name)+","+Enc(value)+","+(focused?"1":"0")+","+(IsWindowEnabled(h)?"1":"0"));
      return true;
    };
    EnumChildWindows(d,cb,IntPtr.Zero);
    GC.KeepAlive(cb);
    return String.Join(";",rows.ToArray());
  }

  public static string DialogBlocksPoint(int x,int y) {
    IntPtr d=ActiveDialog();
    if(d==IntPtr.Zero) return "OK";
    IntPtr at=TopAt(x,y);
    if(at==IntPtr.Zero || at==d) return "OK";
    // Only block clicks into the disabled owner chain; other applications and dialog popups remain usable.
    for(IntPtr owner=GetWindow(d,4);owner!=IntPtr.Zero;owner=GetWindow(owner,4)) {
      if(at==owner && !IsWindowEnabled(at)) return "BLOCKED";
      uint a,b; GetWindowThreadProcessId(at,out a); GetWindowThreadProcessId(owner,out b);
      if(a!=b) break;
    }
    return "OK";
  }

  static string WindowEntry(IntPtr h) {
    h = VisibleHandle(h);
    RECT r; FrameRect(h, out r);
    uint pid; GetWindowThreadProcessId(h, out pid);
    string process = "";
    try { process = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }
    string state = IsIconic(h) ? "minimized" : IsZoomed(h) ? "maximized" : "normal";
    return h.ToInt64() + "," + r.Left + "," + r.Top + "," + (r.Right-r.Left) + "," + (r.Bottom-r.Top) + "," +
      state + "," + (h == Root(GetForegroundWindow()) ? "1" : "0") + "," + Enc(Title(h)) + "," + Enc(process) + "," + Enc(ClassOf(h));
  }

  public static string WindowsList() {
    List<string> result = new List<string>();
    foreach (IntPtr h in TopWindows()) {
      if (ClickThrough(h)) continue;
      long ex = ExtStyle(h);
      string title = Title(h);
      if (title.Length == 0) continue;
      if ((ex & 0x80) != 0 && GetWindow(h, 4) == IntPtr.Zero) continue;
      result.Add(WindowEntry(h));
    }
    return result.Count == 0 ? "NONE" : String.Join(";", result.ToArray());
  }
  public static string WindowById(string id) {
    long n;
    if (!long.TryParse(id, out n)) return "ERR invalid window";
    IntPtr h = new IntPtr(n);
    if (!IsWindow(h) || !IsWindowVisible(h)) return "NONE";
    h = VisibleHandle(h);
    return WindowEntry(h);
  }
  public static string RevealWindow(string id) {
    long n;
    if (!long.TryParse(id, out n)) return "ERR invalid window";
    IntPtr h = new IntPtr(n);
    if (!IsWindow(h) || !IsWindowVisible(h)) return "NONE";
    h = VisibleHandle(h);
    if (IsIconic(h)) return "NONE";
    if (!IsWindowEnabled(h)) return WindowEntry(h);
    bool top = (ExtStyle(h) & 8) != 0;
    uint flags = 0x0001 | 0x0002 | 0x0010;
    SetWindowPos(h, top ? new IntPtr(-1) : IntPtr.Zero, 0, 0, 0, 0, flags);
    Thread.Sleep(80);
    if (!top) {
      RECT r;
      bool covered = false;
      if (GetWindowRect(h, out r)) {
        foreach (IntPtr other in TopWindows()) {
          if (other == h) break;
          if (IsIconic(other) || ClickThrough(other) || IsOwnerOverlay(other)) continue;
          if ((ExtStyle(other) & 8) != 0) continue;
          string cls = ClassOf(other);
          if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") continue;
          RECT o;
          if (!GetWindowRect(other, out o)) continue;
          int cx = (r.Left + r.Right) / 2, cy = (r.Top + r.Bottom) / 2;
          if (o.Left <= cx && cx < o.Right && o.Top <= cy && cy < o.Bottom) { covered = true; break; }
        }
      }
      if (covered) {
        // Change only the stacking order; do not leave the window permanently on top.
        SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, flags);
        SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, flags);
        Thread.Sleep(120);
      }
    }
    return WindowEntry(h);
  }
  public static string WindowAtPoint(int x, int y) {
    IntPtr h = TopAt(x, y);
    return h == IntPtr.Zero ? "NONE" : WindowEntry(h);
  }

  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);

  static void RaiseAndActivate(IntPtr h) {
    if (!IsWindowEnabled(h)) {
      IntPtr popup = GetWindow(h, 6);
      if (popup != IntPtr.Zero && popup != h) h = popup;
    }
    uint flags = 0x0001 | 0x0002 | 0x0040;
    bool top = (ExtStyle(h) & 8) != 0;
    IntPtr fg = GetForegroundWindow();
    uint pid;
    uint current = GetCurrentThreadId();
    uint foregroundThread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out pid);
    uint targetThread = GetWindowThreadProcessId(h, out pid);
    bool a = false, b = false;
    try {
      if (foregroundThread != 0 && foregroundThread != current) a = AttachThreadInput(current, foregroundThread, true);
      if (targetThread != 0 && targetThread != current && targetThread != foregroundThread) b = AttachThreadInput(current, targetThread, true);
      SetWindowPos(h, top ? new IntPtr(-1) : IntPtr.Zero, 0, 0, 0, 0, flags);
      SetForegroundWindow(h);
    } finally {
      if (b) AttachThreadInput(current, targetThread, false);
      if (a) AttachThreadInput(current, foregroundThread, false);
    }
    Thread.Sleep(80);
    if (!top) {
      RECT r;
      bool covered = false;
      if (GetWindowRect(h, out r)) {
        int cx=(r.Left+r.Right)/2, cy=(r.Top+r.Bottom)/2;
        foreach (IntPtr other in TopWindows()) {
          if (other == h) break;
          if (IsIconic(other) || ClickThrough(other) || IsOwnerOverlay(other) || (ExtStyle(other)&8)!=0) continue;
          string cls=ClassOf(other);
          if(cls=="Progman" || cls=="WorkerW" || cls=="Shell_TrayWnd" || cls=="Shell_SecondaryTrayWnd") continue;
          RECT o;
          if(GetWindowRect(other,out o) && o.Left<=cx && o.Right>cx && o.Top<=cy && o.Bottom>cy){covered=true;break;}
        }
      }
      if(covered){
        SetWindowPos(h,new IntPtr(-1),0,0,0,0,flags);
        SetWindowPos(h,new IntPtr(-2),0,0,0,0,flags);
        Thread.Sleep(100);
      }
    }
  }

  static IntPtr FindWindowNamed(string want) {
    long n;
    if (want.StartsWith("id:") && long.TryParse(want.Substring(3), out n)) {
      IntPtr h = new IntPtr(n);
      return IsWindow(h) ? VisibleHandle(Root(h)) : IntPtr.Zero;
    }
    List<IntPtr> all = TopWindows();
    foreach (IntPtr h in all) if (String.Equals(Title(h), want, StringComparison.OrdinalIgnoreCase)) return h;
    if (want.Length > 0 && long.TryParse(want, out n)) {
      foreach (IntPtr h in all) if (h.ToInt64() == n) return h;
    }
    foreach (IntPtr h in all) {
      if (ClickThrough(h)) continue;
      string t = Title(h);
      if (t.Length > 0 && t.IndexOf(want, StringComparison.OrdinalIgnoreCase) >= 0) return h;
    }
    string pwant = want.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? want.Substring(0, want.Length-4) : want;
    foreach (IntPtr h in all) {
      if (Title(h).Length == 0 || ClickThrough(h)) continue;
      uint pid; GetWindowThreadProcessId(h, out pid);
      try {
        if (String.Equals(System.Diagnostics.Process.GetProcessById((int)pid).ProcessName, pwant, StringComparison.OrdinalIgnoreCase)) return h;
      } catch { }
    }
    return IntPtr.Zero;
  }

  public static string ManageWindow(string action, string want, int x, int y, int w, int ht) {
    IntPtr h = FindWindowNamed(want);
    if (h == IntPtr.Zero) return "ERR No open window matches '" + want.Replace('\r',' ').Replace('\n',' ') + "'. List windows with computer_window action list.";
    if (action == "info") return WindowEntry(h);
    string title = Title(h);
    if (action == "close") {
      uint pid; GetWindowThreadProcessId(h, out pid);
      string proc = "";
      try { proc = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }
      if (String.Equals(proc, "Autonomous", StringComparison.OrdinalIgnoreCase) || title == "Autonomous")
        return "ERR The model cannot close the Autonomous app.";
      PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
      Thread.Sleep(250);
      return IsWindow(h) && IsWindowVisible(h) ? WindowEntry(h) : "CLOSED";
    }
    if (action == "minimize") {
      ShowWindowAsync(h, 6);
    } else if (action == "maximize") {
      ShowWindowAsync(h, 3);
      SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    } else if (action == "restore" || action == "switch") {
      if (IsIconic(h) || (action == "restore" && IsZoomed(h))) ShowWindowAsync(h, 9);
      Thread.Sleep(120);
      // Raise the window without activation tricks; clicking it will then deliver the input.
      bool top = (ExtStyle(h) & 8) != 0;
      SetWindowPos(h, top ? new IntPtr(-1) : IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0040);
      IntPtr popup = GetWindow(h, 6); // GW_ENABLEDPOPUP: a modal dialog owned by this window
      if (!IsWindowEnabled(h) && popup != IntPtr.Zero && popup != h)
        SetWindowPos(popup, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
      if (!IsOwner(h)) RaiseAndActivate(h);
    } else if (action == "move" || action == "resize" || action == "bounds") {
      if (IsIconic(h) || IsZoomed(h)) { ShowWindowAsync(h, 9); Thread.Sleep(120); }
      RECT r; GetWindowRect(h, out r);
      int nx = r.Left, ny = r.Top, nw = r.Right-r.Left, nh = r.Bottom-r.Top;
      if (action == "move" || action == "bounds") { nx=x; ny=y; }
      if (action == "resize" || action == "bounds") { nw=Math.Max(100,w); nh=Math.Max(80,ht); }
      if (!SetWindowPos(h, IntPtr.Zero, nx, ny, nw, nh, 0x0004 | 0x0010)) return "ERR Windows could not move or resize that window. It may require administrator rights.";
    } else return "ERR Unknown window action.";
    Thread.Sleep(180);
    if (action == "switch" || action == "restore" || action == "maximize") {
      RECT r; GetWindowRect(h, out r);
      lastBackgroundTarget = DefaultChild(h);
      lastTargetX = Math.Max(r.Left, Math.Min(r.Right-1, (r.Left+r.Right)/2));
      lastTargetY = Math.Max(r.Top, Math.Min(r.Bottom-1, (r.Top+r.Bottom)/2));
    }
    return WindowEntry(h);
  }

  static int lastTargetX = -1, lastTargetY = -1;


  static bool IsTextControl(IntPtr h) {
    string c=ClassOf(h);
    return c=="Edit" || c.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase) ||
      c.StartsWith("WindowsForms10.EDIT",StringComparison.OrdinalIgnoreCase) ||
      c.StartsWith("WindowsForms10.RICHEDIT",StringComparison.OrdinalIgnoreCase);
  }
  static bool IsChromium(IntPtr h) {
    string c=ClassOf(Root(h));
    return c.StartsWith("Chrome_WidgetWin") || c.StartsWith("MozillaWindowClass");
  }
  static IntPtr DefaultChild(IntPtr root) {
    uint pid; uint thread=GetWindowThreadProcessId(root,out pid);
    GUITHREADINFO gi=new GUITHREADINFO(); gi.cbSize=Marshal.SizeOf(typeof(GUITHREADINFO));
    if(GetGUIThreadInfo(thread,ref gi) && gi.hwndFocus!=IntPtr.Zero && Root(gi.hwndFocus)==Root(root)) return gi.hwndFocus;
    IntPtr child=IntPtr.Zero;
    EnumProc cb=delegate(IntPtr h,IntPtr l) {
      if(!IsWindowVisible(h)) return true;
      if(ClassOf(h)=="Chrome_RenderWidgetHostHWND" || IsTextControl(h)) { child=h; return false; }
      return true;
    };
    EnumChildWindows(root,cb,IntPtr.Zero); GC.KeepAlive(cb);
    return child!=IntPtr.Zero ? child : root;
  }
  public static void RememberReal(int x,int y) {
    IntPtr h=TargetAt(x,y);
    if(h!=IntPtr.Zero) { lastBackgroundTarget=h; lastTargetX=x; lastTargetY=y; }
  }
  public static void TrackTarget(int x, int y, string id) {
    long n;
    if (!long.TryParse(id, out n)) return;
    IntPtr h = new IntPtr(n);
    if (!IsWindow(h)) return;
    IntPtr at = TargetAt(x, y);
    lastBackgroundTarget = at != IntPtr.Zero && Root(at) == Root(h) ? at : DefaultChild(h);
    lastTargetX = x; lastTargetY = y;
  }
  public static void ForgetTarget() {
    lastBackgroundTarget=IntPtr.Zero; lastTargetX=-1; lastTargetY=-1;
  }
  public static string KeyboardRoute() {
    if(lastBackgroundTarget==IntPtr.Zero || !IsWindow(lastBackgroundTarget)) return "current";
    IntPtr root=Root(lastBackgroundTarget);
    IntPtr fg=Root(GetForegroundWindow());
    if(fg==root) return "current";
    if(fg!=IntPtr.Zero && Root(GetWindow(fg,4))==root) return "current";
    if(IsIconic(root)) { ShowWindowAsync(root,9); Thread.Sleep(150); }
    RECT r; GetWindowRect(root,out r);
    int x=lastTargetX,y=lastTargetY;
    if(x<r.Left || x>=r.Right || y<r.Top || y>=r.Bottom || lastTargetX==-1 && lastTargetY==-1) {
      RECT c; GetWindowRect(lastBackgroundTarget,out c);
      x=(c.Left+c.Right)/2; y=(c.Top+c.Bottom)/2;
    }
    if(TopAt(x,y)!=root) {
      bool top=(ExtStyle(root)&8)!=0;
      SetWindowPos(root,top ? new IntPtr(-1) : IntPtr.Zero,0,0,0,0,0x0001|0x0002|0x0010);
      Thread.Sleep(80);
    }
    return "click "+x+" "+y;
  }
  public static string CheckDesktop(int x,int y,bool atPoint) {
    IntPtr desk=OpenInputDesktop(0,false,0x0100);
    if(desk==IntPtr.Zero) return "ERR The Windows secure desktop is active (a UAC prompt or the lock screen). It cannot be automated; ask the user to respond to it.";
    CloseDesktop(desk);
    IntPtr h=atPoint ? TopAt(x,y) : (lastBackgroundTarget!=IntPtr.Zero && IsWindow(lastBackgroundTarget) ? lastBackgroundTarget : GetForegroundWindow());
    if(h==IntPtr.Zero) return "OK";
    uint pid; GetWindowThreadProcessId(Root(h),out pid);
    try {
      string p=System.Diagnostics.Process.GetProcessById((int)pid).ProcessName;
      if(String.Equals(p,"consent",StringComparison.OrdinalIgnoreCase) || ClassOf(Root(h))=="Credential Dialog Xaml Host")
        return "ERR A Windows security or UAC dialog is open. It cannot be automated; ask the user to respond to it.";
    } catch {}
    if(SameProcessElevated(h))
      return "ERR The target window runs as administrator, and Windows blocks input from a non-elevated app. Ask the user to perform this step.";
    return "OK";
  }
  static IntPtr ScrollTarget(IntPtr h,bool horizontal,bool formsOnly) {
    IntPtr c=h;
    while(c!=IntPtr.Zero) {
      int style=GetWindowLong(c,-16);
      string cls=ClassOf(c);
      int mask=horizontal ? 0x00100000 : 0x00300000;
      if((style&mask)!=0 && (!formsOnly || cls.StartsWith("WindowsForms10."))) return c;
      if(c==Root(h)) break;
      c=GetParent(c);
    }
    return formsOnly ? IntPtr.Zero : h;
  }
  static void AbsoluteMove(int x,int y) {
    int left=GetSystemMetrics(76),top=GetSystemMetrics(77);
    int width=Math.Max(1,GetSystemMetrics(78)),height=Math.Max(1,GetSystemMetrics(79));
    int nx=Normalize(x-left,width),ny=Normalize(y-top,height);
    uint flags=0x0001|0x8000|0x4000;
    if(MouseInputEvent(flags,nx,ny)==0)
      throw new InvalidOperationException("Windows could not move the pointer. The desktop may be locked.");
    POINT p;
    // Correct rounding differences with another movement event; do not warp the cursor.
    if(GetCursorPos(out p) && (p.X!=x || p.Y!=y) && Math.Abs(p.X-x)<=2 && Math.Abs(p.Y-y)<=2) {
      nx=Math.Max(0,Math.Min(65535,nx+(int)Math.Round((x-p.X)*65536.0/width)));
      ny=Math.Max(0,Math.Min(65535,ny+(int)Math.Round((y-p.Y)*65536.0/height)));
      MouseInputEvent(flags,nx,ny);
    }
  }

  public static string SetPosition(int x, int y) {
    return SetCursorPos(x, y) ? "OK" : "ERR Windows could not move the pointer. The desktop may be locked.";
  }
}
"@

[WinInput]::EnableDpi()
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()

function Decode([string]$b64) {
  return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if ($line.Length -eq 0) { continue }
  try {
    if ($line -eq 'PING') {
      [Console]::Out.WriteLine('PONG')
    } elseif ($line -eq 'QUIT') {
      break
    } elseif ($line -eq 'POS') {
      [Console]::Out.WriteLine([WinInput]::Position())
    } elseif ($line -eq 'WINDOWS') {
      [Console]::Out.WriteLine([WinInput]::WindowsList())
    } elseif ($line.StartsWith('REVEAL ')) {
      [Console]::Out.WriteLine([WinInput]::RevealWindow($line.Substring(7)))
    } elseif ($line.StartsWith('WINDOWINFO ')) {
      [Console]::Out.WriteLine([WinInput]::WindowById($line.Substring(11)))
    } elseif ($line.StartsWith('WINDOWAT ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::WindowAtPoint([int]$parts[1],[int]$parts[2]))
    } elseif ($line.StartsWith('WINDOW ')) {
      $parts = $line.Split(' ')
      $c = $parts[2].Split(',')
      [Console]::Out.WriteLine([WinInput]::ManageWindow($parts[1],(Decode $parts[3]),[int]$c[0],[int]$c[1],[int]$c[2],[int]$c[3]))
    } elseif ($line.StartsWith('TRACK ')) {
      $parts = $line.Split(' ')
      [WinInput]::TrackTarget([int]$parts[1],[int]$parts[2],$parts[3])
      [Console]::Out.WriteLine('OK')
    } elseif ($line -eq 'KROUTE') {
      [Console]::Out.WriteLine([WinInput]::KeyboardRoute())
    } elseif ($line -eq 'FORGET') {
      [WinInput]::ForgetTarget()
      [Console]::Out.WriteLine('OK')
    } elseif ($line -eq 'CLEAROWNER') {
      [Console]::Out.WriteLine([WinInput]::ClearOwner())
    } elseif ($line -eq 'RECEIVED') {
      [Console]::Out.WriteLine([WinInput]::LastReceived())
    } elseif ($line -eq 'DESKTOP') {
      [Console]::Out.WriteLine([WinInput]::CheckDesktop(0,0,$false))
    } elseif ($line -eq 'DIALOG') {
      [Console]::Out.WriteLine([WinInput]::DialogInfo())
    } elseif ($line.StartsWith('DIALOGBLOCK ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::DialogBlocksPoint([int]$parts[1], [int]$parts[2]))
    } elseif ($line -eq 'FGINFO') {
      [Console]::Out.WriteLine([WinInput]::ForegroundInfo())
    } elseif ($line.StartsWith('SETPOS ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::SetPosition([int]$parts[1], [int]$parts[2]))
    } elseif ($line.StartsWith('BGCLICK ')) {
      $parts = $line.Split(' ')
      $count = 1
      if ($parts.Length -gt 4) { $count = [int]$parts[4] }
      [Console]::Out.WriteLine([WinInput]::BackgroundClick([int]$parts[1], [int]$parts[2], $parts[3], $count))
    } elseif ($line.StartsWith('BGMOVE ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::BackgroundMove([int]$parts[1], [int]$parts[2]))
    } elseif ($line.StartsWith('BGDRAG ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::BackgroundDrag([int]$parts[1], [int]$parts[2], [int]$parts[3], [int]$parts[4]))
    } elseif ($line.StartsWith('BGSCROLL ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::BackgroundScroll([int]$parts[1], [int]$parts[2], [int]$parts[3], [int]$parts[4]))
    } elseif ($line.StartsWith('BGTYPE ')) {
      [Console]::Out.WriteLine([WinInput]::BackgroundType((Decode $line.Substring(7))))
    } elseif ($line.StartsWith('BGKEY ')) {
      [Console]::Out.WriteLine([WinInput]::BackgroundKey((Decode $line.Substring(6))))
    } elseif ($line -eq 'RELEASE') {
      [Console]::Out.WriteLine([WinInput]::ReleaseAll())
    } elseif ($line -eq 'SCREEN') {
      [Console]::Out.WriteLine([WinInput]::ScreenSize())
    } elseif ($line.StartsWith('PATH ')) {
      [Console]::Out.WriteLine([WinInput]::MovePath($line.Substring(5)))
    } elseif ($line.StartsWith('MOVE ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::Move([int]$parts[1], [int]$parts[2]))
    } elseif ($line.StartsWith('CLICK ')) {
      $parts = $line.Split(' ')
      $count = 1
      if ($parts.Length -gt 4) { $count = [int]$parts[4] }
      [Console]::Out.WriteLine([WinInput]::Click([int]$parts[1], [int]$parts[2], $parts[3], $count))
    } elseif ($line.StartsWith('DRAG ')) {
      $parts = $line.Split(' ')
      if ($parts.Length -gt 5) {
        [int[]]$coords = @($parts[1..($parts.Length-1)] | ForEach-Object { [int]$_ })
        [Console]::Out.WriteLine([WinInput]::DragPath($coords))
      } else {
        [Console]::Out.WriteLine([WinInput]::Drag([int]$parts[1], [int]$parts[2], [int]$parts[3], [int]$parts[4]))
      }
    } elseif ($line.StartsWith('SCROLL ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::Scroll([int]$parts[1], [int]$parts[2], [int]$parts[3], [int]$parts[4]))
    } elseif ($line.StartsWith('TYPE ')) {
      $blocked = [WinInput]::CheckDesktop(0,0,$false)
      if ($blocked -ne 'OK') { [Console]::Out.WriteLine($blocked); [Console]::Out.Flush(); continue }
      [Console]::Out.WriteLine([WinInput]::TypeText((Decode $line.Substring(5))))
    } elseif ($line.StartsWith('KEY ')) {
      $blocked = [WinInput]::CheckDesktop(0,0,$false)
      if ($blocked -ne 'OK') { [Console]::Out.WriteLine($blocked); [Console]::Out.Flush(); continue }
      [Console]::Out.WriteLine([WinInput]::Key((Decode $line.Substring(4))))
    } else {
      [Console]::Out.WriteLine('ERR unknown')
    }
  } catch {
      [Console]::Out.WriteLine('ERR ' + $_.Exception.Message.Replace([string][char]13,' ').Replace([string][char]10,' '))
  }
  [Console]::Out.Flush()
}
