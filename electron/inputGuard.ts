// Distinguish reading or searching source code from commands that actually synthesize input.

type Segment = { text: string; pipe: boolean };

/** Split shell commands outside quotes. */
function segments(command: string): Segment[] {
  const out: Segment[] = [];
  let current = '';
  let quote = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      current += c;
      if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"') { quote = c; current += c; continue; }
    if (c === ';' || c === '\n' || c === '|' || c === '&') {
      const doubled = (c === '|' || c === '&') && command[i + 1] === c;
      if (current.trim()) out.push({ text: current.trim(), pipe: c === '|' && !doubled });
      current = '';
      if (doubled) i++;
      continue;
    }
    current += c;
  }
  if (current.trim()) out.push({ text: current.trim(), pipe: false });
  return out;
}

const READ_ONLY = new Set([
  'get-content', 'gc', 'cat', 'type', 'select-string', 'sls', 'rg', 'grep', 'egrep', 'fgrep', 'findstr',
  'get-childitem', 'gci', 'ls', 'dir', 'head', 'tail', 'more', 'wc', 'sort-object', 'sort',
  'select-object', 'select', 'measure-object', 'format-list', 'format-table', 'fl', 'ft', 'out-string',
  'out-host', 'write-output', 'write-host', 'echo', 'printf', 'where.exe', 'where', 'which', 'get-command',
  'fd', 'find', 'test-path', 'get-item', 'resolve-path', 'get-filehash', 'diff', 'uniq', 'cut', 'nl',
]);

function firstWord(segment: string): string {
  const rest = segment.trim().replace(/^(?:(?:sudo|env|nohup)\s+)+/i, '');
  const word = (rest.match(/^("[^"]+"|'[^']+'|\S+)/)?.[1] ?? '').replace(/^["']|["']$/g, '');
  return word.split(/[\\/]/).pop()!.toLowerCase();
}

function readOnly(segment: string): boolean {
  const word = firstWord(segment);
  if (segment.includes('`') || segment.includes('$(') || segment.includes('>')) return false;
  if (word === 'git') return /^\s*git\s+(?:grep|show|diff|log|status|blame)\b/i.test(segment) && !/--output|--open-files/.test(segment);
  if (word === 'find' && /-(?:exec|execdir|delete|ok)\b/i.test(segment)) return false;
  if (word === 'rg' && /--pre(?:\s|=)|--hostname-bin/.test(segment)) return false;
  if (word === 'sort' && /(?:\s-o\b|--output)/.test(segment)) return false;
  return READ_ONLY.has(word);
}

export function synthesizesInput(command: string): boolean {
  const parts = segments(command);
  const active: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let informational = readOnly(parts[i].text);
    // Reading a file and piping it into an interpreter executes its contents.
    for (let j = i; informational && parts[j].pipe && j + 1 < parts.length; j++) {
      if (!readOnly(parts[j + 1].text)) informational = false;
    }
    if (!informational) active.push(parts[i].text);
  }
  if (!active.length) return false;

  for (const part of active) {
    if (/\b(?:xdotool|ydotool)(?:\.exe)?\b[^\n]*\b(?:click|mousedown|mouseup|mousemove|key|keydown|keyup|type)\b/i.test(part)) return true;
    if (/\bcliclick\b[^\n]*\s["']?(?:c|dc|rc|tc|dd|du|dm|dr|m|t|kp|kd|ku):/i.test(part)) return true;
    if (/^(?:wtype|dotool|xte)$/.test(firstWord(part))) return true;
  }

  const text = active.join('\n');
  if (/\b(?:SetCursorPos|mouse_event|SendInput|keybd_event|SetPhysicalCursorPos|CGEventPost|CGEventCreateMouseEvent|CGEventCreateKeyboardEvent)(?:\s*\(|\s*\.\s*Invoke\b)/i.test(text)) return true;
  if (/\b(?:SetCursorPos|mouse_event|SendInput|keybd_event|SetPhysicalCursorPos)\b/i.test(text) &&
      /\b(?:Add-Type|DllImport|GetProcAddress|ctypes|GetDelegateForFunctionPointer|WinInput)\b/i.test(text)) return true;
  if (/\bWinInput\s*\]?\s*::\s*(?:Click|Drag|Move|MovePath|Scroll|Type|Key|SetPosition)\b/i.test(text)) return true;
  if (/\b(?:pyautogui|pydirectinput|robotjs)\b[\s\S]*\b(?:click|mouseDown|mouseUp|moveTo|moveRel|dragTo|drag|write|typewrite|press|keyDown|keyUp|scroll|hotkey)\s*\(/i.test(text)) return true;
  if (/\bSendKeys\b/i.test(text) && /System\.Windows\.Forms|WScript\.Shell|Script\.Shell|\.SendKeys\s*\(|SendKeys\s*\]\s*::/i.test(text)) return true;
  if (/\bosascript\b/i.test(text) && /\b(?:keystroke|key\s+code|click)\b/i.test(text)) return true;
  if (/\buser32\b/i.test(text) && /\b\w*(?:cursor|PostMessage|SendMessage)\w*\s*\(/i.test(text)) return true;
  return false;
}
