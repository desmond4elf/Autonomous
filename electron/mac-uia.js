// macOS accessibility helper for Autonomous computer use (JXA: osascript -l JavaScript mac-uia.js).
// Input: JSON in EA_UIA_REQUEST {op: read|find, window?, depth?, max?, id?, name?, type?, set?, text?}
// Output: JSON on stdout, same shape as win-uia.ps1. Coordinates are macOS logical points (origin top-left).
ObjC.import('Foundation');
ObjC.import('ApplicationServices');

function reply(obj) {
  var data = $(JSON.stringify(obj)).dataUsingEncoding($.NSUTF8StringEncoding);
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(data);
}

function clip(s, n) {
  if (s === null || s === undefined) return '';
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '...' : s;
}

function safe(fn, fallback) {
  try {
    var v = fn();
    return v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

var ROLE_NAMES = {
  AXButton: 'Button', AXTextField: 'Edit', AXTextArea: 'Edit', AXStaticText: 'Text', AXCheckBox: 'CheckBox',
  AXRadioButton: 'RadioButton', AXPopUpButton: 'ComboBox', AXComboBox: 'ComboBox', AXMenuButton: 'Button',
  AXMenuItem: 'MenuItem', AXMenu: 'Menu', AXMenuBar: 'MenuBar', AXMenuBarItem: 'MenuItem', AXWindow: 'Window',
  AXGroup: 'Group', AXScrollArea: 'Pane', AXSplitGroup: 'Pane', AXList: 'List', AXOutline: 'Tree', AXTable: 'Table',
  AXRow: 'DataItem', AXCell: 'DataItem', AXLink: 'Hyperlink', AXImage: 'Image', AXTabGroup: 'Tab', AXToolbar: 'ToolBar',
  AXSlider: 'Slider', AXSheet: 'Window', AXDrawer: 'Pane', AXDisclosureTriangle: 'Button', AXHeading: 'Text',
  AXWebArea: 'Document', AXApplication: 'Window'
};

function roleOf(el) {
  var role = safe(function () { return el.role(); }, '') || '';
  return ROLE_NAMES[role] || String(role).replace(/^AX/, '') || 'Unknown';
}

function nameOf(el) {
  var n = safe(function () { return el.title(); }, '') || safe(function () { return el.description(); }, '') || '';
  if (!n) {
    var role = safe(function () { return el.role(); }, '');
    if (role === 'AXStaticText' || role === 'AXTextField' || role === 'AXTextArea') {
      var v = safe(function () { return el.value(); }, '');
      if (typeof v === 'string') n = v;
    }
  }
  return clip(n, 80);
}

function valueOf(el) {
  var role = safe(function () { return el.role(); }, '');
  var v = safe(function () { return el.value(); }, null);
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') v = safe(function () { return v.js; }, null);
  if (v === null || v === undefined) return null;
  if (role === 'AXStaticText') return null;
  var s = clip(v, 120);
  return s ? s : null;
}

function boundsOf(el) {
  var p = safe(function () { return el.position(); }, null);
  var s = safe(function () { return el.size(); }, null);
  if (!p || !s) return null;
  var w = Number(s[0]), h = Number(s[1]);
  if (!(w > 0 && h > 0)) return null;
  return { x: Number(p[0]), y: Number(p[1]), w: w, h: h };
}

function enabledOf(el) {
  var e = safe(function () { return el.enabled(); }, true);
  return e !== false;
}

function hashId(text) {
  var h = 5381;
  for (var i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return 'e' + h.toString(36);
}

function run(argv) {
  var env = $.NSProcessInfo.processInfo.environment;
  var raw = env.objectForKey('EA_UIA_REQUEST');
  var req;
  try {
    req = JSON.parse(raw.js);
  } catch (e) {
    reply({ ok: false, error: 'Invalid accessibility request.' });
    return;
  }
  try {
    if (!$.AXIsProcessTrusted()) {
      reply({ ok: false, error: 'Accessibility permission is missing. Open System Settings > Privacy & Security > Accessibility and allow Autonomous.' });
      return;
    }
  } catch (e) {}

  var se = Application('System Events');
  var want = typeof req.window === 'string' ? req.window.trim() : '';
  var maxDepth = req.depth ? Number(req.depth) : 7;
  var maxItems = req.max ? Number(req.max) : 90;

  function apps() {
    return safe(function () { return se.processes.whose({ backgroundOnly: false })(); }, []);
  }

  function windowsOf(proc) {
    return safe(function () { return proc.windows(); }, []);
  }

  function appName(proc) {
    return safe(function () { return proc.name(); }, '') || '';
  }

  function windowTitle(win, proc) {
    var t = safe(function () { return win.title(); }, '') || safe(function () { return win.name(); }, '') || '';
    return t || appName(proc);
  }

  // Resolve the root element and a title.
  var roots = [];
  var rootInfo = { title: '', type: 'Window' };
  var list = apps();
  if (want === 'desktop') {
    var wins = [];
    for (var a = 0; a < list.length; a++) {
      var ws = windowsOf(list[a]);
      for (var b = 0; b < ws.length; b++) {
        var bb = boundsOf(ws[b]);
        if (!bb) continue;
        var title = windowTitle(ws[b], list[a]);
        var label = appName(list[a]) && title !== appName(list[a]) ? appName(list[a]) + ' - ' + title : title;
        wins.push({
          id: hashId('w' + a + '_' + b + label), rid: a + '.' + b, depth: 0, type: 'Window', name: clip(label, 120),
          value: null, enabled: true,
          x: Math.round(bb.x + bb.w / 2), y: Math.round(bb.y + bb.h / 2), w: Math.round(bb.w), h: Math.round(bb.h)
        });
      }
    }
    reply({ ok: true, window: { title: 'Desktop', type: 'Pane' }, items: wins.slice(0, maxItems), truncated: wins.length > maxItems });
    return;
  }
  if (want) {
    var lower = want.toLowerCase();
    outer: for (var c = 0; c < list.length; c++) {
      var wl = windowsOf(list[c]);
      for (var d = 0; d < wl.length; d++) {
        var t2 = (windowTitle(wl[d], list[c]) + ' ' + appName(list[c])).toLowerCase();
        if (t2.indexOf(lower) >= 0) {
          roots = [wl[d]];
          rootInfo = { title: clip(windowTitle(wl[d], list[c]), 120), type: 'Window' };
          break outer;
        }
      }
    }
    if (!roots.length) {
      reply({ ok: false, error: "No window title contains '" + want + "'." });
      return;
    }
  } else {
    var front = null;
    for (var f = 0; f < list.length; f++) {
      if (safe(function () { return list[f].frontmost(); }, false)) { front = list[f]; break; }
    }
    if (!front) front = list[0];
    if (!front) {
      reply({ ok: false, error: 'No open app windows were found.' });
      return;
    }
    var fw = windowsOf(front);
    if (fw.length) {
      roots = [fw[0]];
      rootInfo = { title: clip(windowTitle(fw[0], front), 120), type: 'Window' };
    } else {
      roots = [front];
      rootInfo = { title: clip(appName(front), 120), type: 'Window' };
    }
  }

  var items = [];
  var live = [];
  var truncated = false;
  var CONTAINERS = { Group: 1, Pane: 1, Unknown: 1, ScrollBar: 1, Splitter: 1 };

  function visit(el, depth, path) {
    if (items.length >= maxItems) { truncated = true; return; }
    var kids = safe(function () { return el.uiElements(); }, []);
    for (var i = 0; i < kids.length; i++) {
      if (items.length >= maxItems) { truncated = true; return; }
      var child = kids[i];
      var childPath = path + '.' + i;
      var bnd = boundsOf(child);
      if (bnd) {
        var type = roleOf(child);
        var name = nameOf(child);
        var val = valueOf(child);
        if (!(CONTAINERS[type] && !name && !val)) {
          items.push({
            id: hashId(childPath + type + name), rid: childPath, depth: depth, type: type, name: name, value: val,
            enabled: enabledOf(child),
            x: Math.round(bnd.x + bnd.w / 2), y: Math.round(bnd.y + bnd.h / 2), w: Math.round(bnd.w), h: Math.round(bnd.h)
          });
          live.push(child);
        }
        if (depth + 1 < maxDepth) visit(child, depth + 1, childPath);
      } else if (depth + 1 < maxDepth) {
        visit(child, depth + 1, childPath);
      }
    }
  }

  for (var r = 0; r < roots.length; r++) visit(roots[r], 0, String(r));

  if (req.op !== 'find') {
    reply({ ok: true, window: rootInfo, items: items, truncated: truncated });
    return;
  }

  var id = typeof req.id === 'string' ? req.id.trim() : '';
  var nm = typeof req.name === 'string' ? req.name.trim().toLowerCase() : '';
  var ty = typeof req.type === 'string' ? req.type.trim().toLowerCase() : '';
  var index = -1;
  for (var k = 0; k < items.length; k++) {
    if (id) {
      if (items[k].id === id) { index = k; break; }
      continue;
    }
    if (nm && items[k].name.toLowerCase().indexOf(nm) < 0) continue;
    if (ty && items[k].type.toLowerCase() !== ty) continue;
    if (!nm && !ty) continue;
    index = k;
    break;
  }
  if (index < 0) {
    reply({ ok: false, error: 'Element not found.' });
    return;
  }
  var match = items[index];
  var target = live[index];
  var bnd2 = boundsOf(target);
  if (bnd2) {
    match.x = Math.round(bnd2.x + bnd2.w / 2);
    match.y = Math.round(bnd2.y + bnd2.h / 2);
  }
  var done = '';
  if (req.op === 'find' && req.set) {
    var role = safe(function () { return target.role(); }, '');
    if (role === 'AXTextField' || role === 'AXTextArea' || role === 'AXComboBox') {
      try {
        target.value = String(req.text === undefined ? '' : req.text);
        done = 'value';
      } catch (e) { done = ''; }
    }
    if (!done) {
      try { target.focused = true; done = 'focused'; } catch (e) { done = ''; }
    }
  } else {
    try {
      var actions = safe(function () { return target.actions.name(); }, []);
      if (actions.indexOf('AXPress') >= 0) {
        target.actions.byName('AXPress').perform();
        done = 'invoke';
      }
    } catch (e) { done = ''; }
  }
  reply({ ok: true, element: match, done: done, window: rootInfo });
}
