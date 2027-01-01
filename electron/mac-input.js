// macOS input helper for Autonomous computer use (JXA, run with: osascript -l JavaScript mac-input.js).
// Same line protocol as win-input.ps1: prints READY, answers each command with one line.
// Coordinates are macOS logical points (global display coordinates, origin top-left), the same space AX uses.
ObjC.import('Foundation');
ObjC.import('CoreGraphics');
ObjC.import('ApplicationServices');

function out(line) {
  var data = $(String(line) + '\n').dataUsingEncoding($.NSUTF8StringEncoding);
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(data);
}

function sleep(ms) {
  if (ms > 0) $.NSThread.sleepForTimeInterval(ms / 1000);
}

var stdinBuffer = '';
var stdinEof = false;
function readLine() {
  var stdin = $.NSFileHandle.fileHandleWithStandardInput;
  while (true) {
    var nl = stdinBuffer.indexOf('\n');
    if (nl >= 0) {
      var line = stdinBuffer.slice(0, nl);
      stdinBuffer = stdinBuffer.slice(nl + 1);
      return line.replace(/\r$/, '');
    }
    if (stdinEof) {
      if (stdinBuffer.length) {
        var rest = stdinBuffer;
        stdinBuffer = '';
        return rest;
      }
      return null;
    }
    var data = stdin.availableData;
    if (!data || data.length === 0) {
      stdinEof = true;
      continue;
    }
    stdinBuffer += $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
  }
}

function cursor() {
  var e = $.CGEventCreate($());
  return $.CGEventGetLocation(e);
}

function screenSize() {
  var b = $.CGDisplayBounds($.CGMainDisplayID());
  return Math.round(b.size.width) + ' ' + Math.round(b.size.height);
}

var L_DOWN = $.kCGEventLeftMouseDown, L_UP = $.kCGEventLeftMouseUp, L_DRAG = $.kCGEventLeftMouseDragged;
var R_DOWN = $.kCGEventRightMouseDown, R_UP = $.kCGEventRightMouseUp, R_DRAG = $.kCGEventRightMouseDragged;
var O_DOWN = $.kCGEventOtherMouseDown, O_UP = $.kCGEventOtherMouseUp, O_DRAG = $.kCGEventOtherMouseDragged;
var BTN_L = $.kCGMouseButtonLeft, BTN_R = $.kCGMouseButtonRight, BTN_O = $.kCGMouseButtonCenter;

function post(e) {
  $.CGEventPost($.kCGHIDEventTap, e);
}

function mouseEvent(type, x, y, button, clickState) {
  var e = $.CGEventCreateMouseEvent($(), type, $.CGPointMake(x, y), button);
  if (clickState) $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, clickState);
  post(e);
}

function moveTo(x, y) {
  mouseEvent($.kCGEventMouseMoved, x, y, BTN_L, 0);
}

function ease(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function durationFor(d) {
  return Math.max(100, Math.min(400, Math.round(100 + d * 0.3)));
}

function glideTo(x, y) {
  var from = cursor();
  var dx = x - from.x, dy = y - from.y;
  var dist = Math.sqrt(dx * dx + dy * dy);
  if (dist < 1.5) { moveTo(x, y); return; }
  var ms = durationFor(dist);
  var steps = Math.max(4, Math.floor(ms / 8));
  var delay = Math.max(1, Math.floor(ms / steps));
  for (var i = 1; i < steps; i++) {
    var e = ease(i / steps);
    moveTo(Math.round(from.x + dx * e), Math.round(from.y + dy * e));
    sleep(delay);
  }
  moveTo(x, y);
}

function movePath(text) {
  var parts = text.split(/\s+/).filter(function (p) { return p.length; }).map(Number);
  if (parts.length < 2 || parts.length % 2 !== 0 || parts.some(function (n) { return !isFinite(n); })) return 'ERR path';
  var count = parts.length / 2;
  var cur = cursor();
  var total = 0, px = cur.x, py = cur.y;
  for (var i = 0; i < count; i++) {
    var x = parts[i * 2], y = parts[i * 2 + 1];
    total += Math.sqrt((x - px) * (x - px) + (y - py) * (y - py));
    px = x; py = y;
  }
  var totalMs = Math.min(6000, Math.max(300, total * 0.6));
  for (var j = 0; j < count; j++) {
    var tx = parts[j * 2], ty = parts[j * 2 + 1];
    cur = cursor();
    var seg = Math.sqrt((tx - cur.x) * (tx - cur.x) + (ty - cur.y) * (ty - cur.y));
    if (seg < 1.5) { moveTo(tx, ty); continue; }
    var ms = total > 0 ? Math.round(totalMs * seg / total) : 0;
    var steps = Math.max(1, Math.floor(ms / 8));
    var delay = Math.max(1, Math.floor(ms / steps));
    for (var k = 1; k <= steps; k++) {
      var t = k / steps;
      moveTo(Math.round(cur.x + (tx - cur.x) * t), Math.round(cur.y + (ty - cur.y) * t));
      sleep(delay);
    }
    moveTo(tx, ty);
  }
  return 'OK';
}

function buttons(name) {
  if (name === 'right') return { down: R_DOWN, up: R_UP, drag: R_DRAG, btn: BTN_R };
  if (name === 'middle') return { down: O_DOWN, up: O_UP, drag: O_DRAG, btn: BTN_O };
  return { down: L_DOWN, up: L_UP, drag: L_DRAG, btn: BTN_L };
}

function click(x, y, button, count) {
  glideTo(x, y);
  sleep(25);
  var b = buttons(button);
  if (!(count >= 1)) count = 1;
  if (count > 3) count = 3;
  for (var i = 1; i <= count; i++) {
    mouseEvent(b.down, x, y, b.btn, i);
    sleep(20);
    mouseEvent(b.up, x, y, b.btn, i);
    if (i < count) sleep(60);
  }
  return 'OK';
}

function drag(x1, y1, x2, y2) {
  glideTo(x1, y1);
  sleep(80);
  mouseEvent(L_DOWN, x1, y1, BTN_L, 1);
  try {
  sleep(80);
  var dist = Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1));
  var steps = Math.max(12, Math.min(80, Math.floor(dist / 12)));
  var ms = Math.max(250, Math.min(900, Math.floor(dist * 0.6)));
  for (var i = 1; i <= steps; i++) {
    var e = ease(i / steps);
    mouseEvent(L_DRAG, Math.round(x1 + (x2 - x1) * e), Math.round(y1 + (y2 - y1) * e), BTN_L, 1);
    sleep(Math.max(1, Math.floor(ms / steps)));
  }
  sleep(80);
  } finally {
    mouseEvent(L_UP, x2, y2, BTN_L, 1);
  }
  return 'OK';
}

// dx/dy are wheel notches; positive dy scrolls down, positive dx scrolls right.
function scroll(x, y, dx, dy) {
  glideTo(x, y);
  sleep(30);
  var vertical = Math.min(50, Math.abs(dy));
  for (var i = 0; i < vertical; i++) {
    // On macOS a positive wheel value scrolls the content up, so invert to match "positive dy = down".
    post($.CGEventCreateScrollWheelEvent($(), $.kCGScrollEventUnitLine, 2, dy > 0 ? -1 : 1, 0));
    sleep(8);
  }
  var horizontal = Math.min(50, Math.abs(dx));
  for (var j = 0; j < horizontal; j++) {
    post($.CGEventCreateScrollWheelEvent($(), $.kCGScrollEventUnitLine, 2, 0, dx > 0 ? -1 : 1));
    sleep(8);
  }
  return 'OK';
}

function keyEvent(code, down, flags) {
  var e = $.CGEventCreateKeyboardEvent($(), code, down);
  if (flags) $.CGEventSetFlags(e, flags);
  post(e);
}

function typeText(text) {
  var chars = Array.from(text);
  for (var i = 0; i < chars.length; i++) {
    var c = chars[i];
    if (c === '\r') continue;
    if (c === '\n') { keyEvent(36, true, 0); keyEvent(36, false, 0); sleep(2); continue; }
    if (c === '\t') { keyEvent(48, true, 0); keyEvent(48, false, 0); sleep(2); continue; }
    var units = [];
    for (var u = 0; u < c.length; u++) units.push(c.charCodeAt(u));
    var down = $.CGEventCreateKeyboardEvent($(), 0, true);
    $.CGEventKeyboardSetUnicodeString(down, units.length, units);
    post(down);
    var up = $.CGEventCreateKeyboardEvent($(), 0, false);
    $.CGEventKeyboardSetUnicodeString(up, units.length, units);
    post(up);
    sleep(2);
  }
  return 'OK';
}

var NAMED = {
  enter: 36, 'return': 36, esc: 53, escape: 53, tab: 48, space: 49, backspace: 51, back: 51,
  delete: 117, del: 117, insert: 114, ins: 114, home: 115, end: 119, pageup: 116, pgup: 116, pagedown: 121, pgdn: 121,
  up: 126, down: 125, left: 123, right: 124, capslock: 57, menu: 110, apps: 110,
  plus: 24, minus: 27, comma: 43, period: 47, slash: 44,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
  f13: 105, f14: 107, f15: 113, f16: 106, f17: 64, f18: 79, f19: 80, f20: 90
};

var LETTERS = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '=': 24, '9': 25, '7': 26, '-': 28, '8': 29, '0': 30,
  ']': 30 - 0 + 0, o: 31, u: 32, '[': 33, i: 34, p: 35, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42,
  ',': 43, '/': 44, n: 45, m: 46, '.': 47, '`': 50
};
LETTERS[']'] = 30;

var FLAG_SHIFT = 0x20000, FLAG_CTRL = 0x40000, FLAG_ALT = 0x80000, FLAG_CMD = 0x100000;

function modifierFlag(name) {
  if (name === 'ctrl' || name === 'control') return FLAG_CTRL;
  if (name === 'alt' || name === 'option') return FLAG_ALT;
  if (name === 'shift') return FLAG_SHIFT;
  if (name === 'cmd' || name === 'command' || name === 'meta' || name === 'win' || name === 'windows' || name === 'super') return FLAG_CMD;
  return 0;
}

function key(combo) {
  var raw = combo.trim();
  var parts = raw.toLowerCase().split('+');
  var flags = 0;
  var keyName = '';
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim();
    if (!p) continue;
    var m = modifierFlag(p);
    if (m) { flags |= m; continue; }
    keyName = p;
  }
  if (raw === '+') keyName = '+';
  var code = -1;
  if (keyName) {
    if (Object.prototype.hasOwnProperty.call(NAMED, keyName)) code = NAMED[keyName];
    else if (keyName.length === 1 && Object.prototype.hasOwnProperty.call(LETTERS, keyName)) code = LETTERS[keyName];
    else if (keyName.length === 1) {
      // Unknown character: type it with the modifiers held.
      var units = [keyName.charCodeAt(0)];
      var d = $.CGEventCreateKeyboardEvent($(), 0, true);
      $.CGEventKeyboardSetUnicodeString(d, 1, units);
      if (flags) $.CGEventSetFlags(d, flags);
      post(d);
      var u = $.CGEventCreateKeyboardEvent($(), 0, false);
      $.CGEventKeyboardSetUnicodeString(u, 1, units);
      if (flags) $.CGEventSetFlags(u, flags);
      post(u);
      return 'OK';
    } else return 'ERR key ' + keyName;
  } else if (!flags) {
    return 'ERR key';
  }
  if (code < 0) {
    // Modifier alone: press and release it.
    var codes = [];
    if (flags & FLAG_CTRL) codes.push(59);
    if (flags & FLAG_ALT) codes.push(58);
    if (flags & FLAG_SHIFT) codes.push(56);
    if (flags & FLAG_CMD) codes.push(55);
    var held = 0;
    for (var a = 0; a < codes.length; a++) { held |= flagForCode(codes[a]); keyEvent(codes[a], true, held); }
    sleep(15);
    for (var b = codes.length - 1; b >= 0; b--) { held &= ~flagForCode(codes[b]); keyEvent(codes[b], false, held); }
    return 'OK';
  }
  if ((flags & FLAG_SHIFT) === 0 && keyName.length === 1 && /[A-Z]/.test(raw.split('+').pop().trim())) flags |= FLAG_SHIFT;
  keyEvent(code, true, flags);
  sleep(15);
  keyEvent(code, false, flags);
  return 'OK';
}

function flagForCode(code) {
  if (code === 59) return FLAG_CTRL;
  if (code === 58) return FLAG_ALT;
  if (code === 56) return FLAG_SHIFT;
  return FLAG_CMD;
}

function decode(b64) {
  var data = $.NSData.alloc.initWithBase64EncodedStringOptions($(b64), 0);
  if (!data || data.isNil()) return '';
  return $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
}

function trusted() {
  try { return Boolean($.AXIsProcessTrusted()); } catch (e) { return true; }
}

var ACCESS_ERR = 'ERR Accessibility permission is missing. Open System Settings > Privacy & Security > Accessibility and allow Autonomous, then turn Computer use off and on again.';


// ---- Background input: events delivered to one process with CGEventPostToPid, without moving the real cursor. ----
var bgPid = 0;

function pidAtPoint(x, y) {
  try {
    var list = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);
    var arr = ObjC.castRefToObject(list);
    var n = arr.count;
    for (var i = 0; i < n; i++) {
      var w = arr.objectAtIndex(i);
      var layer = w.objectForKey('kCGWindowLayer').js;
      if (layer !== 0) continue;
      var b = w.objectForKey('kCGWindowBounds');
      var bx = b.objectForKey('X').js, by = b.objectForKey('Y').js;
      var bw = b.objectForKey('Width').js, bh = b.objectForKey('Height').js;
      if (x >= bx && y >= by && x < bx + bw && y < by + bh) return w.objectForKey('kCGWindowOwnerPID').js;
    }
  } catch (e) {
    return 0;
  }
  return 0;
}

function postPid(e, pid) {
  $.CGEventPostToPid(pid, e);
}

function bgMouse(type, x, y, button, clickState, pid) {
  var e = $.CGEventCreateMouseEvent($(), type, $.CGPointMake(x, y), button);
  if (clickState) $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, clickState);
  postPid(e, pid);
}

function bgClick(x, y, button, count) {
  var pid = pidAtPoint(x, y);
  if (!pid) return 'ERR background unsupported';
  bgPid = pid;
  var b = button === 'right' ? { down: R_DOWN, up: R_UP, btn: BTN_R } : button === 'middle' ? { down: O_DOWN, up: O_UP, btn: BTN_O } : { down: L_DOWN, up: L_UP, btn: BTN_L };
  bgMouse($.kCGEventMouseMoved, x, y, BTN_L, 0, pid);
  count = Math.max(1, Math.min(3, count));
  for (var i = 1; i <= count; i++) {
    bgMouse(b.down, x, y, b.btn, i, pid);
    sleep(20);
    bgMouse(b.up, x, y, b.btn, i, pid);
    if (i < count) sleep(60);
  }
  return 'OK';
}

function bgMove(x, y) {
  var pid = pidAtPoint(x, y);
  if (!pid) return 'ERR background unsupported';
  bgMouse($.kCGEventMouseMoved, x, y, BTN_L, 0, pid);
  return 'OK';
}

function bgDrag(x1, y1, x2, y2) {
  var pid = pidAtPoint(x1, y1);
  if (!pid) return 'ERR background unsupported';
  bgPid = pid;
  bgMouse(L_DOWN, x1, y1, BTN_L, 1, pid);
  try {
    sleep(60);
    var steps = 16;
    for (var i = 1; i <= steps; i++) {
      bgMouse(L_DRAG, Math.round(x1 + (x2 - x1) * i / steps), Math.round(y1 + (y2 - y1) * i / steps), BTN_L, 1, pid);
      sleep(20);
    }
  } finally {
    bgMouse(L_UP, x2, y2, BTN_L, 1, pid);
  }
  return 'OK';
}

function bgScroll(x, y, dx, dy) {
  var pid = pidAtPoint(x, y);
  if (!pid) return 'ERR background unsupported';
  var e = $.CGEventCreateScrollWheelEvent($(), $.kCGScrollEventUnitLine, 2, -dy, dx);
  $.CGEventSetLocation(e, $.CGPointMake(x, y));
  postPid(e, pid);
  return 'OK';
}

function frontPid() {
  if (bgPid) return bgPid;
  try {
    var list = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);
    var arr = ObjC.castRefToObject(list);
    for (var i = 0; i < arr.count; i++) {
      var w = arr.objectAtIndex(i);
      if (w.objectForKey('kCGWindowLayer').js === 0) return w.objectForKey('kCGWindowOwnerPID').js;
    }
  } catch (e) {}
  return 0;
}

function bgType(text) {
  var pid = frontPid();
  if (!pid) return 'ERR background unsupported';
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (code === 13) continue;
    var isReturn = code === 10;
    var down = $.CGEventCreateKeyboardEvent($(), isReturn ? 36 : 0, true);
    var up = $.CGEventCreateKeyboardEvent($(), isReturn ? 36 : 0, false);
    if (!isReturn) {
      var s = $(text[i]);
      $.CGEventKeyboardSetUnicodeString(down, 1, s);
      $.CGEventKeyboardSetUnicodeString(up, 1, s);
    }
    postPid(down, pid);
    postPid(up, pid);
    sleep(5);
  }
  return 'OK';
}

function foregroundInfo() {
  try {
    var list = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);
    var arr = ObjC.castRefToObject(list);
    for (var i = 0; i < arr.count; i++) {
      var w = arr.objectAtIndex(i);
      if (w.objectForKey('kCGWindowLayer').js !== 0) continue;
      var b = w.objectForKey('kCGWindowBounds');
      var name = w.objectForKey('kCGWindowName');
      var title = name ? name.js : '';
      var id = w.objectForKey('kCGWindowNumber').js;
      var pid = w.objectForKey('kCGWindowOwnerPID').js;
      var enc = $.NSString.alloc.initWithUTF8String(title).dataUsingEncoding($.NSUTF8StringEncoding).base64EncodedStringWithOptions(0).js;
      return id + ' ' + pid + ' ' + Math.round(b.objectForKey('X').js) + ' ' + Math.round(b.objectForKey('Y').js) + ' ' + Math.round(b.objectForKey('Width').js) + ' ' + Math.round(b.objectForKey('Height').js) + ' ' + enc;
    }
  } catch (e) {}
  return 'NONE';
}

function handle(line) {
  var needsTrust = /^(MOVE|PATH|CLICK|DRAG|SCROLL|TYPE|KEY) /.test(line);
  if (needsTrust && !trusted()) return ACCESS_ERR;
  if (line === 'RELEASE') {
    mouseEvent(L_UP, cursor().x, cursor().y, BTN_L, 1);
    mouseEvent(R_UP, cursor().x, cursor().y, BTN_R, 1);
    [56, 59, 58, 55].forEach(function (code) { keyEvent(code, false, 0); });
    return 'OK';
  }
  if (line === 'FGINFO') return foregroundInfo();
  if (line.indexOf('SETPOS ') === 0) { var sp = line.split(' '); $.CGWarpMouseCursorPosition($.CGPointMake(Number(sp[1]), Number(sp[2]))); return 'OK'; }
  if (line.indexOf('BGCLICK ') === 0) { var bp = line.split(' '); return bgClick(Number(bp[1]), Number(bp[2]), bp[3], bp.length > 4 ? Number(bp[4]) : 1); }
  if (line.indexOf('BGMOVE ') === 0) { var bm = line.split(' '); return bgMove(Number(bm[1]), Number(bm[2])); }
  if (line.indexOf('BGDRAG ') === 0) { var bd = line.split(' '); return bgDrag(Number(bd[1]), Number(bd[2]), Number(bd[3]), Number(bd[4])); }
  if (line.indexOf('BGSCROLL ') === 0) { var bs = line.split(' '); return bgScroll(Number(bs[1]), Number(bs[2]), Number(bs[3]), Number(bs[4])); }
  if (line.indexOf('BGTYPE ') === 0) return bgType(decode(line.slice(7)));
  if (line.indexOf('BGKEY ') === 0) return 'ERR background unsupported';
  if (line === 'PING') return 'PONG';
  if (line === 'POS') { var c = cursor(); return Math.round(c.x) + ' ' + Math.round(c.y); }
  if (line === 'SCREEN') return screenSize();
  if (line.indexOf('PATH ') === 0) return movePath(line.slice(5));
  var parts = line.split(' ');
  if (line.indexOf('MOVE ') === 0) { glideTo(Number(parts[1]), Number(parts[2])); return 'OK'; }
  if (line.indexOf('CLICK ') === 0) return click(Number(parts[1]), Number(parts[2]), parts[3], parts.length > 4 ? Number(parts[4]) : 1);
  if (line.indexOf('DRAG ') === 0) { drag(Number(parts[1]), Number(parts[2]), Number(parts[3]), Number(parts[4])); return 'OK'; }
  if (line.indexOf('SCROLL ') === 0) return scroll(Number(parts[1]), Number(parts[2]), Number(parts[3]), Number(parts[4]));
  if (line.indexOf('TYPE ') === 0) return typeText(decode(line.slice(5)));
  if (line.indexOf('KEY ') === 0) return key(decode(line.slice(4)));
  return 'ERR unknown';
}

function run() {
  out('READY');
  while (true) {
    var line = readLine();
    if (line === null) break;
    line = line.trim();
    if (!line) continue;
    if (line === 'QUIT') break;
    var reply;
    try { reply = handle(line); } catch (e) { reply = 'ERR command'; }
    out(reply);
  }
}
