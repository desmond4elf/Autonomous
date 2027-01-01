import { execFile } from 'node:child_process';
import { closeSync, openSync, readSync, statSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type LaunchKind = 'app' | 'process';

const GUI_APPS = new Set([
  'notepad', 'notepad++', 'calc', 'calculator', 'mspaint', 'explorer', 'winword', 'excel', 'powerpnt',
  'outlook', 'onenote', 'mspub', 'msaccess', 'wordpad', 'taskmgr', 'charmap', 'snippingtool',
  'chrome', 'msedge', 'microsoft-edge', 'firefox', 'brave', 'brave-browser', 'opera', 'vivaldi',
  'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'safari',
  'code', 'code-insiders', 'codium', 'vscodium', 'subl', 'sublime_text', 'sublime-text', 'atom', 'cursor',
  'soffice', 'libreoffice', 'scalc', 'swriter', 'gimp', 'inkscape', 'blender', 'vlc', 'spotify',
  'gedit', 'gnome-text-editor', 'gnome-calculator', 'kate', 'kwrite', 'mousepad', 'xed', 'pluma',
  'leafpad', 'featherpad', 'nautilus', 'dolphin', 'thunar', 'evince', 'okular',
  'eog', 'gwenview', 'discord', 'slack', 'telegram-desktop', 'arduino-ide',
  'xdg-open', 'open', 'devenv', 'rider', 'idea', 'idea64', 'pycharm', 'pycharm64',
  'webstorm', 'webstorm64', 'postman', 'obsidian', 'teams', 'ms-teams', 'windowsterminal', 'wt',
]);

function executableName(value: string): string {
  return value.replace(/^["']|["']$/g, '').split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '');
}

function quoteAwareParts(command: string): string[] {
  const parts: string[] = [];
  let text = '', quote = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if ((c === '"' || c === "'") && (!quote || quote === c)) {
      quote = quote ? '' : c;
      text += c;
      continue;
    }
    if (!quote && (c === ';' || c === '\n' || c === '|' || c === '&')) {
      // PowerShell's call operator starts a command.
      if (c === '&' && !text.trim() && command[i + 1] !== '&') continue;
      if (c === '&' && (command[i - 1] === '>' || command[i - 1] === '<' || command[i + 1] === '>')) {
        text += c;
        continue;
      }
      if ((c === '&' || c === '|') && command[i + 1] === c) i++;
      if (text.trim()) parts.push(text.trim());
      text = '';
      continue;
    }
    text += c;
  }
  if (text.trim()) parts.push(text.trim());
  return parts;
}

const WAIT = /(?:^|\s)(?:--wait|-wait|--version|--help|-help|\/\?|--headless(?:=\S+)?|--convert-to|--print-to|--invisible)(?=\s|$)/i;

function windowsGuiExecutable(word: string, cwd: string): boolean {
  const name = word.replace(/^["']|["']$/g, '');
  if (!name || /[$%\x60]/.test(name)) return false;
  const candidates: string[] = [];
  const n = /\.[a-z0-9]+$/i.test(name) ? name : name + '.exe';
  if (path.isAbsolute(n)) candidates.push(n);
  else if (/[\\/]/.test(n)) candidates.push(path.resolve(cwd, n));
  else {
    candidates.push(path.resolve(cwd, n));
    for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
      if (dir) candidates.push(path.join(dir.replace(/^"|"$/g, ''), n));
    }
  }
  for (const file of candidates) {
    let fd: number | undefined;
    try {
      if (!statSync(file).isFile()) continue;
      fd = openSync(file, 'r');
      const dos = Buffer.alloc(64);
      readSync(fd, dos, 0, 64, 0);
      if (dos.toString('ascii', 0, 2) !== 'MZ') return false;
      const pe = dos.readUInt32LE(0x3c);
      const header = Buffer.alloc(94);
      readSync(fd, header, 0, header.length, pe);
      return header.toString('ascii', 0, 4) === 'PE\0\0' && header.readUInt16LE(24 + 68) === 2;
    } catch {
      // Windows app execution aliases may not be readable as ordinary files.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return false;
}

export function explicitlyWaits(command: string): boolean {
  return WAIT.test(command) || /(?:^|\s)(?:code|cursor|subl)(?:\.exe)?\s+(?:.*\s)?-w(?:\s|$)/i.test(command) ||
    /(?:^|[\s/])open\s+(?:.*\s)?-[a-z]*w[a-z]*(?:\s|$)/i.test(command);
}

function classify(part: string, cwd: string, platform: NodeJS.Platform): LaunchKind | null {
  let text = part.trim().replace(/^&\s*/, '');
  while (/^(?:(?:sudo|env|nohup|exec)\s+|[A-Za-z_]\w*=[^\s]*\s+)/.test(text)) {
    text = text.replace(/^(?:(?:sudo|env|nohup|exec)\s+|[A-Za-z_]\w*=[^\s]*\s+)/, '');
  }
  const match = text.match(/^("[^"]+"|'[^']+'|\S+)(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  const word = match[1];
  const args = match[2] ?? '';
  const name = executableName(word);
  const lower = args.toLowerCase();
  if (explicitlyWaits(text)) return null;

  if (!(name === 'open' && platform === 'win32') && GUI_APPS.has(name)) return 'app';
  const unquoted = word.replace(/^["']|["']$/g, '');
  if (/\.app\/Contents\/MacOS\//i.test(unquoted)) return 'app';
  if (platform === 'win32') {
    if (name === 'cmd') {
      const nested = args.match(/^\/(?:c|k)\s+([\s\S]+)$/i);
      if (nested) {
        const inner = nested[1];
        if (/^start\s/i.test(inner)) {
          if (/\/wait\b/i.test(inner)) return null;
          return classify(inner.replace(/^start\s+(?:""\s+)?/i, ''), cwd, platform);
        }
        return classify(inner, cwd, platform);
      }
    }
    if (windowsGuiExecutable(word, cwd)) return 'app';
  }

  const cmd = (name + ' ' + lower).trim();
  if (
    /^(?:npm|pnpm|yarn|bun)\s+(?:(?:run|run-script)\s+)?(?:dev|start|serve|preview|watch)(?::\S+)?(?:\s|$)/.test(cmd) ||
    /^(?:(?:npx|pnpx|bunx)\s+)?vite(?:\s+(?:dev|serve|preview))?(?:\s+--?\S+)*$/.test(cmd) ||
    /^(?:(?:npx|pnpx|bunx)\s+)?next\s+(?:dev|start)(?:\s|$)/.test(cmd) ||
    /^(?:(?:npx|pnpx|bunx)\s+)?(?:nodemon|http-server)(?:\s|$)/.test(cmd) ||
    /^(?:uvicorn|gunicorn|hypercorn)(?:\s|$)/.test(cmd) ||
    /^(?:py|python\d*(?:\.\d+)*)\s+(?:-m\s+(?:http\.server|uvicorn|flask\s+run)|.*manage\.py\s+runserver)(?:\s|$)/.test(cmd) ||
    /^flask\s+run(?:\s|$)/.test(cmd) ||
    /^php\s+-s(?:\s|$)/.test(cmd) ||
    /^(?:rails|bundle\s+exec\s+rails)\s+(?:s|server)(?:\s|$)/.test(cmd) ||
    (/^docker(?:-compose|\s+compose)\s+up(?:\s|$)/.test(cmd) && !/(?:^|\s)(?:-d|--detach)(?:\s|$)/.test(lower)) ||
    (/^tail(?:\s|$)/.test(name) && /(?:^|\s)(?:-[a-zA-Z]*[fF][a-zA-Z]*|--follow)(?:=\S+)?(?:\s|$)/.test(args)) ||
    (name === 'ping' && /(?:^|\s)-t(?:\s|$)/i.test(args)) ||
    /^dotnet\s+watch(?:\s|$)/.test(cmd)
  ) return 'process';
  return null;
}

/** Classify the first effective command. Preceding builds or other commands are respected. */
export function launchedKind(command: string, cwd: string, platform: NodeJS.Platform = process.platform): LaunchKind | null {
  for (const part of quoteAwareParts(command)) {
    const kind = classify(part, cwd, platform);
    if (kind) return kind;
    if (/^(?:cd|chdir|set-location|sl|pushd|push-location)(?:\s|$)/i.test(part)) continue;
    return null;
  }
  return null;
}

function output(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
        resolve(error ? '' : String(stdout));
      });
    } catch {
      resolve('');
    }
  });
}

interface Proc {
  pid: number;
  ppid: number;
  gui: boolean;
}

/** Detect GUI descendants, including applications not in the list of known launchers. */
export async function hasGuiDescendant(rootPid: number): Promise<boolean> {
  let procs: Proc[] = [];
  const pid = Math.trunc(rootPid);
  try {
    if (process.platform === 'win32') {
      const script = [
        '$ErrorActionPreference="SilentlyContinue"',
        '$all=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine)',
        '$ids=New-Object "System.Collections.Generic.HashSet[int]"',
        '[void]$ids.Add(' + pid + ')',
        'do { $added=$false; foreach($p in $all){if(!$ids.Contains([int]$p.ProcessId) -and $ids.Contains([int]$p.ParentProcessId)){[void]$ids.Add([int]$p.ProcessId);$added=$true}} } while($added)',
        '$found=$false',
        'foreach($p in $all){',
        ' if([int]$p.ProcessId -eq ' + pid + ' -or !$ids.Contains([int]$p.ProcessId)){continue}',
        ' $n=[IO.Path]::GetFileNameWithoutExtension([string]$p.Name).ToLowerInvariant()',
        ' if(@("powershell","pwsh","cmd","conhost","wsl","ubuntu") -contains $n){continue}',
        ' if([string]$p.CommandLine -match "(?i)(--headless|--wait|--convert-to)"){continue}',
        ' $proc=Get-Process -Id $p.ProcessId',
        ' if($proc -and $proc.MainWindowHandle -ne 0){$found=$true;break}',
        '}',
        'if($found){"GUI"}',
      ].join('\n');
      return (await output('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')])).trim() === 'GUI';
    }
    if (process.platform === 'darwin') {
      const text = await output('/bin/ps', ['-axo', 'pid=,ppid=,args=']);
      procs = text.split('\n').flatMap((line) => {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
        if (!m) return [];
        const args = m[3];
        const first = args.split(/\s+/)[0];
        const waiting = /(?:^|\s)(?:--headless|--wait|--convert-to)(?:\s|=|$)/.test(args);
        // The shell itself contains the command text; only inspect the executable at the start.
        const gui = !waiting && (/^(?:\/|[~]).*?\.app\/Contents\/MacOS\//i.test(args.split(' -')[0]) && !/^\/(?:bin|usr\/bin)\/(?:sh|bash|zsh|dash|fish)\b/.test(args) ||
          GUI_APPS.has(executableName(first)));
        return [{ pid: Number(m[1]), ppid: Number(m[2]), gui }];
      });
    } else {
      for (const entry of readdirSync('/proc')) {
        if (!/^\d+$/.test(entry)) continue;
        try {
          const stat = readFileSync('/proc/' + entry + '/stat', 'utf8');
          const end = stat.lastIndexOf(')');
          const fields = stat.slice(end + 2).split(' ');
          if (fields[0] === 'Z') continue;
          const args = readFileSync('/proc/' + entry + '/cmdline', 'utf8').split('\0').filter(Boolean);
          const name = executableName(args[0] ?? '');
          const waiting = args.some((a) => /^--(?:headless|wait|convert-to)(?:=|$)/.test(a));
          let gui = GUI_APPS.has(name);
          if (!gui && !waiting && args.length && !['sh', 'bash', 'zsh', 'dash', 'fish', 'ps', 'cat', 'grep'].includes(name)) {
            const maps = readFileSync('/proc/' + entry + '/maps', 'utf8');
            gui = /\/(?:libgtk-3|libgtk-4|libgtk-x11-2\.0|libQt[56]Widgets|libQt6Quick|libwx_gtk)[^/\s]*/.test(maps);
          }
          procs.push({ pid: Number(entry), ppid: Number(fields[1]), gui: gui && !waiting });
        } catch {
          // Other users' processes and processes that exited are not inspectable.
        }
      }
    }
  } catch {
    return false;
  }
  const ids = new Set([pid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of procs) {
      if (!ids.has(p.pid) && ids.has(p.ppid)) {
        ids.add(p.pid);
        changed = true;
      }
    }
  }
  return procs.some((p) => p.pid !== pid && ids.has(p.pid) && p.gui);
}

export function reportsServerReady(text: string): boolean {
  return /(?:listening\s+(?:on|at)|server\s+(?:is\s+)?(?:running|started|listening)|serving\s+HTTP\s+on|\bready\s+in\s+\d|\blocal:\s+https?:\/\/)/i.test(text.replace(/\x1b\[[0-9;]*m/g, ''));
}
