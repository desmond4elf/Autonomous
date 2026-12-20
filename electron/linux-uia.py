#!/usr/bin/env python3
"""Linux accessibility (AT-SPI2) helper for Autonomous computer use.

Input: JSON in EA_UIA_REQUEST {op: read|find, window?, depth?, max?, id?, name?, type?, set?, text?}
Output: JSON on stdout, same shape as win-uia.ps1. Coordinates are screen pixels.
If pyatspi is missing or AT-SPI is unavailable, prints {"ok": false, "error": ...}.
"""
import json
import os
import sys

INSTALL_HINT = "Install AT-SPI bindings, for example: sudo apt install python3-pyatspi"


def reply(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()


def clip(value, n):
    if value is None:
        return ""
    text = " ".join(str(value).split())
    return text[:n] + "..." if len(text) > n else text


def safe(fn, fallback=None):
    try:
        value = fn()
        return fallback if value is None else value
    except Exception:
        return fallback


def main():
    try:
        req = json.loads(os.environ.get("EA_UIA_REQUEST", ""))
    except Exception:
        reply({"ok": False, "error": "Invalid accessibility request."})
        return
    try:
        import pyatspi
    except Exception:
        reply({"ok": False, "error": "Reading the screen through accessibility needs pyatspi. " + INSTALL_HINT})
        return

    try:
        desktop = pyatspi.Registry.getDesktop(0)
    except Exception as exc:
        reply({"ok": False, "error": "AT-SPI is not available: " + clip(exc, 150)})
        return

    want = str(req.get("window") or "").strip()
    max_depth = int(req.get("depth") or 7)
    max_items = int(req.get("max") or 90)

    def role(el):
        return clip(safe(lambda: el.getRoleName(), "unknown"), 40).title().replace(" ", "")

    def name(el):
        return clip(safe(lambda: el.name, ""), 80)

    def value(el):
        try:
            t = el.queryText()
            text = t.getText(0, min(t.characterCount, 200))
            text = clip(text, 120)
            if text and text != name(el):
                return text
        except Exception:
            pass
        try:
            v = el.queryValue()
            return clip(v.currentValue, 40)
        except Exception:
            pass
        return None

    def bounds(el):
        try:
            ext = el.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
            if ext.width <= 0 or ext.height <= 0:
                return None
            return ext.x, ext.y, ext.width, ext.height
        except Exception:
            return None

    def enabled(el):
        try:
            return el.getState().contains(pyatspi.STATE_ENABLED)
        except Exception:
            return True

    def showing(el):
        try:
            st = el.getState()
            return not st.contains(pyatspi.STATE_DEFUNCT)
        except Exception:
            return True

    def apps():
        result = []
        for i in range(safe(lambda: desktop.childCount, 0)):
            app = safe(lambda: desktop.getChildAtIndex(i))
            if app is not None:
                result.append(app)
        return result

    def windows():
        result = []
        for app in apps():
            for i in range(safe(lambda: app.childCount, 0)):
                win = safe(lambda: app.getChildAtIndex(i))
                if win is not None:
                    result.append((app, win))
        return result

    def label(app, win):
        t = clip(safe(lambda: win.name, ""), 120)
        a = clip(safe(lambda: app.name, ""), 60)
        if a and t and a != t:
            return a + " - " + t
        return t or a

    if want == "desktop":
        items = []
        for idx, (app, win) in enumerate(windows()):
            b = bounds(win)
            text = label(app, win)
            if not b or not text:
                continue
            x, y, w, h = b
            items.append({
                "id": "w%d" % idx, "rid": str(idx), "depth": 0, "type": "Window", "name": text, "value": None,
                "enabled": True, "x": round(x + w / 2), "y": round(y + h / 2), "w": round(w), "h": round(h),
            })
        reply({"ok": True, "window": {"title": "Desktop", "type": "Pane"}, "items": items[:max_items], "truncated": len(items) > max_items})
        return

    root = None
    root_title = ""
    if want:
        lower = want.lower()
        for app, win in windows():
            if lower in label(app, win).lower():
                root, root_title = win, label(app, win)
                break
        if root is None:
            reply({"ok": False, "error": "No window title contains '%s'." % want})
            return
    else:
        active = None
        fallback = None
        for app, win in windows():
            try:
                st = win.getState()
                if st.contains(pyatspi.STATE_ACTIVE) or st.contains(pyatspi.STATE_FOCUSED):
                    active = (app, win)
                    break
                if fallback is None and st.contains(pyatspi.STATE_SHOWING):
                    fallback = (app, win)
            except Exception:
                continue
        chosen = active or fallback
        if chosen is None:
            reply({"ok": False, "error": "No open app windows were found."})
            return
        root, root_title = chosen[1], label(*chosen)

    items = []
    live = []
    truncated = [False]
    containers = {"Panel", "Filler", "Section", "LayeredPane", "ScrollPane", "Viewport", "Separator", "SplitPane"}

    def visit(el, depth, path):
        if len(items) >= max_items:
            truncated[0] = True
            return
        count = safe(lambda: el.childCount, 0)
        for i in range(min(count, 500)):
            if len(items) >= max_items:
                truncated[0] = True
                return
            child = safe(lambda: el.getChildAtIndex(i))
            if child is None or not showing(child):
                continue
            child_path = path + "." + str(i)
            b = bounds(child)
            if b:
                r = role(child)
                n = name(child)
                v = value(child)
                if not (r in containers and not n and not v):
                    x, y, w, h = b
                    items.append({
                        "id": "e" + child_path.replace(".", "_"), "rid": child_path, "depth": depth, "type": r, "name": n,
                        "value": v, "enabled": enabled(child),
                        "x": round(x + w / 2), "y": round(y + h / 2), "w": round(w), "h": round(h),
                    })
                    live.append(child)
                if depth + 1 < max_depth:
                    visit(child, depth + 1, child_path)
            elif depth + 1 < max_depth:
                visit(child, depth + 1, child_path)

    visit(root, 0, "0")
    root_info = {"title": clip(root_title, 120), "type": "Window"}

    if req.get("op") != "find":
        if not items:
            reply({"ok": False, "error": "The accessibility tree is empty or not available for this window."})
            return
        reply({"ok": True, "window": root_info, "items": items, "truncated": truncated[0]})
        return

    want_id = str(req.get("id") or "").strip()
    want_name = str(req.get("name") or "").strip().lower()
    want_type = str(req.get("type") or "").strip().lower()
    index = -1
    for k, item in enumerate(items):
        if want_id:
            if item["id"] == want_id:
                index = k
                break
            continue
        if want_name and want_name not in item["name"].lower():
            continue
        if want_type and item["type"].lower() != want_type:
            continue
        if not want_name and not want_type:
            continue
        index = k
        break
    if index < 0:
        reply({"ok": False, "error": "Element not found."})
        return

    match = items[index]
    target = live[index]
    b = bounds(target)
    if b:
        match["x"], match["y"] = round(b[0] + b[2] / 2), round(b[1] + b[3] / 2)
    done = ""
    if req.get("set"):
        try:
            editable = target.queryEditableText()
            target.queryComponent().grabFocus()
            if editable.setTextContents(str(req.get("text") or "")):
                done = "value"
        except Exception:
            done = ""
        if not done:
            try:
                if target.queryComponent().grabFocus():
                    done = "focused"
            except Exception:
                done = ""
    else:
        try:
            action = target.queryAction()
            names = [action.getName(i).lower() for i in range(action.nActions)]
            for preferred in ("click", "press", "activate", "jump", "toggle"):
                if preferred in names:
                    if action.doAction(names.index(preferred)):
                        done = "invoke"
                    break
        except Exception:
            done = ""
    reply({"ok": True, "element": match, "done": done, "window": root_info})


if __name__ == "__main__":
    main()
