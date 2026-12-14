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

  public static string ScreenSize() {
    return GetSystemMetrics(0).ToString() + " " + GetSystemMetrics(1).ToString();
  }

  public static string Position() {
    POINT p;
    if (!GetCursorPos(out p)) return "ERR cursor";
    return p.X.ToString() + " " + p.Y.ToString();
  }

  public static string Move(int x, int y) {
    if (!SetCursorPos(x, y)) return "ERR move";
    return "OK";
  }

  static void ButtonFlags(string button, out uint down, out uint up) {
    down = 0x0002; up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    else if (button == "middle") { down = 0x0020; up = 0x0040; }
  }

  public static string Click(int x, int y, string button, int count) {
    if (!SetCursorPos(x, y)) return "ERR move";
    Thread.Sleep(25);
    uint down, up;
    ButtonFlags(button, out down, out up);
    if (count < 1) count = 1;
    if (count > 3) count = 3;
    for (int i = 0; i < count; i++) {
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      Thread.Sleep(20);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
      if (i + 1 < count) Thread.Sleep(60);
    }
    return "OK";
  }

  public static string Drag(int x1, int y1, int x2, int y2) {
    if (!SetCursorPos(x1, y1)) return "ERR move";
    Thread.Sleep(80);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(80);
    int steps = 24;
    for (int i = 1; i <= steps; i++) {
      int x = x1 + (x2 - x1) * i / steps;
      int y = y1 + (y2 - y1) * i / steps;
      SetCursorPos(x, y);
      Thread.Sleep(12);
    }
    Thread.Sleep(80);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    return "OK";
  }

  // dx/dy are wheel notches; positive dy scrolls down, positive dx scrolls right.
  public static string Scroll(int x, int y, int dx, int dy) {
    if (!SetCursorPos(x, y)) return "ERR move";
    Thread.Sleep(30);
    int vertical = Math.Abs(dy) > 50 ? 50 : Math.Abs(dy);
    for (int i = 0; i < vertical; i++) {
      mouse_event(0x0800, 0, 0, unchecked((uint)(dy > 0 ? -120 : 120)), UIntPtr.Zero);
      Thread.Sleep(8);
    }
    int horizontal = Math.Abs(dx) > 50 ? 50 : Math.Abs(dx);
    for (int i = 0; i < horizontal; i++) {
      mouse_event(0x1000, 0, 0, unchecked((uint)(dx > 0 ? 120 : -120)), UIntPtr.Zero);
      Thread.Sleep(8);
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
      if (sent != 2) return "ERR type";
      Thread.Sleep(2);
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
    if (combo.Trim() == "+") keyName = "+";
    if (keyName.Length > 0) {
      if (named.ContainsKey(keyName)) {
        key = named[keyName];
      } else if (keyName.Length == 1) {
        short scan = VkKeyScan(keyName[0]);
        if (scan == -1) return "ERR key " + keyName;
        key = (ushort)(scan & 0xFF);
        if (((scan >> 8) & 1) != 0 && !mods.Contains(0xA0)) mods.Add(0xA0);
      } else {
        return "ERR key " + keyName;
      }
    } else if (mods.Count == 0) {
      return "ERR key";
    }
    for (int i = 0; i < mods.Count; i++) KeyEvent(mods[i], IsExtended(mods[i]), false);
    Thread.Sleep(15);
    if (key != 0) {
      KeyEvent(key, IsExtended(key), false);
      Thread.Sleep(15);
      KeyEvent(key, IsExtended(key), true);
    }
    Thread.Sleep(15);
    for (int i = mods.Count - 1; i >= 0; i--) KeyEvent(mods[i], IsExtended(mods[i]), true);
    return "OK";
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
    } elseif ($line -eq 'SCREEN') {
      [Console]::Out.WriteLine([WinInput]::ScreenSize())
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
      [Console]::Out.WriteLine([WinInput]::Drag([int]$parts[1], [int]$parts[2], [int]$parts[3], [int]$parts[4]))
    } elseif ($line.StartsWith('SCROLL ')) {
      $parts = $line.Split(' ')
      [Console]::Out.WriteLine([WinInput]::Scroll([int]$parts[1], [int]$parts[2], [int]$parts[3], [int]$parts[4]))
    } elseif ($line.StartsWith('TYPE ')) {
      [Console]::Out.WriteLine([WinInput]::TypeText((Decode $line.Substring(5))))
    } elseif ($line.StartsWith('KEY ')) {
      [Console]::Out.WriteLine([WinInput]::Key((Decode $line.Substring(4))))
    } else {
      [Console]::Out.WriteLine('ERR unknown')
    }
  } catch {
    [Console]::Out.WriteLine('ERR command')
  }
  [Console]::Out.Flush()
}
