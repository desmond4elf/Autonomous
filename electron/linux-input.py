#!/usr/bin/env python3
"""Linux input helper for Autonomous computer use.

Same line protocol as win-input.ps1: prints READY, answers each command with one line.
Backends: xdotool on X11 (also XWayland), ydotool on Wayland.
"""
import base64
import math
import os
import shutil
import subprocess
import sys
import time

MISSING_XDOTOOL = "ERR xdotool is not installed. Install it, for example: sudo apt install xdotool"
MISSING_YDOTOOL = "ERR ydotool is not installed. On Wayland install it, for example: sudo apt install ydotool (and run ydotoold)"
NO_TOOL = "ERR No input tool found. Install xdotool (X11) or ydotool (Wayland), for example: sudo apt install xdotool"


def detect_backend():
    wayland = bool(os.environ.get("WAYLAND_DISPLAY")) or os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland"
    has_xdotool = shutil.which("xdotool") is not None
    has_ydotool = shutil.which("ydotool") is not None
    if not wayland and has_xdotool:
        return "xdotool"
    if wayland and has_ydotool:
        return "ydotool"
    if has_xdotool:
        return "xdotool"
    if has_ydotool:
        return "ydotool"
    return "wayland-missing" if wayland else "x11-missing"


BACKEND = detect_backend()


def run(args, input_text=None):
    result = subprocess.run(args, input=input_text, capture_output=True, text=True, timeout=20)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout or "failed").strip().splitlines()[0][:200])
    return result.stdout


def missing_error():
    if BACKEND == "wayland-missing":
        return MISSING_YDOTOOL
    if BACKEND == "x11-missing":
        return MISSING_XDOTOOL
    return None


def foreground_info():
    if BACKEND != "xdotool":
        return "NONE"
    try:
        win = run(["xdotool", "getactivewindow"]).strip()
        geo = run(["xdotool", "getwindowgeometry", "--shell", win])
        vals = dict(line.split("=", 1) for line in geo.splitlines() if "=" in line)
        name = ""
        try:
            name = run(["xdotool", "getwindowname", win]).strip()
        except Exception:
            pass
        import base64 as b64
        return " ".join([win, "0", vals.get("X", "0"), vals.get("Y", "0"), vals.get("WIDTH", "0"), vals.get("HEIGHT", "0"), b64.b64encode(name.encode()).decode()])
    except Exception:
        return "NONE"


def cursor():
    if BACKEND == "xdotool":
        out = run(["xdotool", "getmouselocation", "--shell"])
        vals = dict(line.split("=", 1) for line in out.splitlines() if "=" in line)
        return int(vals["X"]), int(vals["Y"])
    return LAST[0], LAST[1]


LAST = [0, 0]


def move_abs(x, y):
    x, y = int(round(x)), int(round(y))
    if BACKEND == "xdotool":
        run(["xdotool", "mousemove", str(x), str(y)])
    else:
        run(["ydotool", "mousemove", "--absolute", "-x", str(x), "-y", str(y)])
    LAST[0], LAST[1] = x, y


def screen_size():
    if BACKEND == "xdotool":
        out = run(["xdotool", "getdisplaygeometry"]).split()
        return out[0] + " " + out[1]
    try:
        out = subprocess.run(["xdotool", "getdisplaygeometry"], capture_output=True, text=True, timeout=5).stdout.split()
        if len(out) == 2:
            return out[0] + " " + out[1]
    except Exception:
        pass
    return "ERR screen"


def ease(t):
    return 4 * t * t * t if t < 0.5 else 1 - pow(-2 * t + 2, 3) / 2


def glide_to(x, y):
    fx, fy = cursor()
    dx, dy = x - fx, y - fy
    dist = math.hypot(dx, dy)
    if dist < 1.5:
        move_abs(x, y)
        return
    ms = max(100, min(400, round(100 + dist * 0.3)))
    steps = max(4, ms // 8)
    delay = max(1, ms // steps)
    for i in range(1, steps):
        e = ease(i / steps)
        move_abs(round(fx + dx * e), round(fy + dy * e))
        time.sleep(delay / 1000)
    move_abs(x, y)


def move_path(text):
    parts = text.split()
    try:
        nums = [float(p) for p in parts]
    except ValueError:
        return "ERR path"
    if len(nums) < 2 or len(nums) % 2:
        return "ERR path"
    pts = [(nums[i], nums[i + 1]) for i in range(0, len(nums), 2)]
    cx, cy = cursor()
    total = 0.0
    for x, y in pts:
        total += math.hypot(x - cx, y - cy)
        cx, cy = x, y
    total_ms = min(6000, max(300, total * 0.6))
    for x, y in pts:
        cx, cy = cursor()
        seg = math.hypot(x - cx, y - cy)
        if seg < 1.5:
            move_abs(x, y)
            continue
        ms = round(total_ms * seg / total) if total > 0 else 0
        steps = max(1, ms // 8)
        delay = max(1, ms // steps)
        for k in range(1, steps + 1):
            t = k / steps
            move_abs(round(cx + (x - cx) * t), round(cy + (y - cy) * t))
            time.sleep(delay / 1000)
        move_abs(x, y)
    return "OK"


BUTTONS_X = {"left": "1", "middle": "2", "right": "3"}
# ydotool button codes: 0x00 left, 0x01 right, 0x02 middle (plus 0x40 down / 0x80 up added by the tool).
BUTTONS_Y = {"left": "0x00", "middle": "0x02", "right": "0x01"}


def button_down(button):
    if BACKEND == "xdotool":
        run(["xdotool", "mousedown", BUTTONS_X.get(button, "1")])
    else:
        run(["ydotool", "click", "--next-delay", "0", hex(0x40 | int(BUTTONS_Y.get(button, "0x00"), 16))])


def button_up(button):
    if BACKEND == "xdotool":
        run(["xdotool", "mouseup", BUTTONS_X.get(button, "1")])
    else:
        run(["ydotool", "click", "--next-delay", "0", hex(0x80 | int(BUTTONS_Y.get(button, "0x00"), 16))])


def click(x, y, button, count):
    glide_to(x, y)
    time.sleep(0.025)
    count = max(1, min(3, count))
    for i in range(count):
        button_down(button)
        time.sleep(0.02)
        button_up(button)
        if i + 1 < count:
            time.sleep(0.06)
    return "OK"


def drag(x1, y1, x2, y2):
    glide_to(x1, y1)
    time.sleep(0.08)
    button_down("left")
    try:
        time.sleep(0.08)
        dist = math.hypot(x2 - x1, y2 - y1)
        steps = max(12, min(80, int(dist / 12)))
        ms = max(250, min(900, int(dist * 0.6)))
        for i in range(1, steps + 1):
            e = ease(i / steps)
            move_abs(round(x1 + (x2 - x1) * e), round(y1 + (y2 - y1) * e))
            time.sleep(max(1, ms // steps) / 1000)
        time.sleep(0.08)
    finally:
        # Never leave the button held if a move fails.
        button_up("left")
    return "OK"


def wheel(button_x, y_code):
    if BACKEND == "xdotool":
        run(["xdotool", "click", button_x])
    else:
        # ydotool: REL_WHEEL 8, REL_HWHEEL 6 via mousemove --wheel? Use "ydotool click" is buttons only.
        run(["ydotool", "mousemove", "--wheel", "--", "0", str(y_code)])


def scroll(x, y, dx, dy):
    glide_to(x, y)
    time.sleep(0.03)
    for _ in range(min(50, abs(dy))):
        if BACKEND == "xdotool":
            run(["xdotool", "click", "5" if dy > 0 else "4"])
        else:
            run(["ydotool", "mousemove", "--wheel", "--", "0", "-1" if dy > 0 else "1"])
        time.sleep(0.008)
    for _ in range(min(50, abs(dx))):
        if BACKEND == "xdotool":
            run(["xdotool", "click", "7" if dx > 0 else "6"])
        else:
            run(["ydotool", "mousemove", "--wheel", "--", "-1" if dx > 0 else "1", "0"])
        time.sleep(0.008)
    return "OK"


def type_text(text):
    text = text.replace("\r", "")
    if not text:
        return "OK"
    if BACKEND == "xdotool":
        run(["xdotool", "type", "--clearmodifiers", "--delay", "2", "--file", "-"], input_text=text)
    else:
        run(["ydotool", "type", "--key-delay", "2", "--file", "-"], input_text=text)
    return "OK"


KEY_NAMES = {
    "enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape", "tab": "Tab", "space": "space",
    "backspace": "BackSpace", "back": "BackSpace", "delete": "Delete", "del": "Delete", "insert": "Insert", "ins": "Insert",
    "home": "Home", "end": "End", "pageup": "Prior", "pgup": "Prior", "pagedown": "Next", "pgdn": "Next",
    "up": "Up", "down": "Down", "left": "Left", "right": "Right", "capslock": "Caps_Lock", "printscreen": "Print",
    "menu": "Menu", "apps": "Menu", "plus": "plus", "minus": "minus", "comma": "comma", "period": "period", "slash": "slash",
}
for _i in range(1, 25):
    KEY_NAMES["f" + str(_i)] = "F" + str(_i)

MODS = {
    "ctrl": "ctrl", "control": "ctrl", "alt": "alt", "option": "alt", "shift": "shift",
    "win": "super", "windows": "super", "meta": "super", "super": "super", "cmd": "super", "command": "super",
}


def key(combo):
    raw = combo.strip()
    parts = raw.lower().split("+")
    mods = []
    key_name = ""
    for part in parts:
        p = part.strip()
        if not p:
            continue
        if p in MODS:
            if MODS[p] not in mods:
                mods.append(MODS[p])
            continue
        key_name = p
    if raw == "+":
        key_name = "+"
    if key_name:
        if key_name in KEY_NAMES:
            name = KEY_NAMES[key_name]
        elif len(key_name) == 1:
            name = key_name
        else:
            return "ERR key " + key_name
    elif mods:
        name = ""
    else:
        return "ERR key"
    seq = "+".join(mods + ([name] if name else []))
    if BACKEND == "xdotool":
        run(["xdotool", "key", "--clearmodifiers", seq])
    else:
        # ydotool key takes key names; fall back to typing for plain characters is unnecessary.
        run(["ydotool", "key", seq])
    return "OK"


def decode(b64):
    return base64.b64decode(b64.strip()).decode("utf-8")


def handle(line):
    err = missing_error()
    if err and line != "PING":
        return err
    if line == "RELEASE":
        for b in ("left", "right", "middle"):
            try:
                button_up(b)
            except Exception:
                pass
        if BACKEND == "xdotool":
            for k in ("ctrl", "shift", "alt", "super"):
                try:
                    run(["xdotool", "keyup", k])
                except Exception:
                    pass
        return "OK"
    if line == "BGCAPS":
        return "UNSUPPORTED"
    if line.startswith("BG"):
        return "ERR background unsupported"
    if line == "FGINFO":
        return foreground_info()
    if line.startswith("SETPOS "):
        parts = line.split()
        move_abs(float(parts[1]), float(parts[2]))
        return "OK"
    if line == "PING":
        return err if err else "PONG"
    if line == "POS":
        x, y = cursor()
        return f"{x} {y}"
    if line == "SCREEN":
        return screen_size()
    if line.startswith("PATH "):
        return move_path(line[5:])
    parts = line.split(" ")
    if line.startswith("MOVE "):
        glide_to(float(parts[1]), float(parts[2]))
        return "OK"
    if line.startswith("CLICK "):
        count = int(parts[4]) if len(parts) > 4 else 1
        return click(float(parts[1]), float(parts[2]), parts[3], count)
    if line.startswith("DRAG "):
        return drag(float(parts[1]), float(parts[2]), float(parts[3]), float(parts[4]))
    if line.startswith("SCROLL "):
        return scroll(float(parts[1]), float(parts[2]), int(float(parts[3])), int(float(parts[4])))
    if line.startswith("TYPE "):
        return type_text(decode(line[5:]))
    if line.startswith("KEY "):
        return key(decode(line[4:]))
    return "ERR unknown"


def main():
    sys.stdout.write("READY\n")
    sys.stdout.flush()
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        if line == "QUIT":
            break
        try:
            reply = handle(line)
        except Exception as exc:  # noqa: BLE001
            reply = "ERR " + (str(exc).replace("\n", " ")[:200] or "command")
        sys.stdout.write(reply + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
