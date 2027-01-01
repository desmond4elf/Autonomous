import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { synthesizesInput } from '../electron/inputGuard.ts';
import { visualHintReport } from '../electron/visualGrounding.ts';
import { buildChatRows } from '../src/lib/chatDisplay.ts';
import { prepareChangeWaits, normalizeBatchStep } from '../electron/batchPlan.ts';

const j = JSON.stringify;
const allowed: string[] = [
  "Get-Content electron/win-input.ps1",
  "Get-Content electron\\win-input.ps1 | Select-String SendInput,mouse_event,SetCursorPos",
  "Select-String -Path electron/win-input.ps1 -Pattern 'SendInput('",
  "rg 'mouse_event|SetCursorPos' electron",
  "cat electron/win-input.ps1",
  "type electron\\win-input.ps1",
  "rg xdotool electron | head -20",
  "git grep SendInput",
  "cat electron/linux-input.py | grep xdotool"
];
for (const c of allowed) assert.equal(synthesizesInput(c), false, c);
const blocked: string[] = [
  "Add-Type -TypeDefinition 'public class X { [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x,int y); }' ",
  "[X]::mouse_event(2,0,0,0,[UIntPtr]::Zero)",
  "[WinInput]::SendInput(1,$a,40)",
  "python -c \"import ctypes; ctypes.windll.user32.SetCursorPos(10,10)\"",
  "xdotool click 1",
  "cliclick c:10,10",
  "echo '[X]::SetCursorPos(1,2)' | Invoke-Expression",
  "cat electron/win-input.ps1; xdotool mousemove 10 10",
  "powershell -Command \"[WinInput]::Click(1,2,'left',1)\""
];
for (const c of blocked) assert.equal(synthesizesInput(c), true, c);

const original = j({ x: 100, y: 200, visual_target: 'Save button' });
assert.match(visualHintReport('computer_click', original, original).notes.join(' '), /used your coordinates as given.*visual hint not applied/);
assert.match(visualHintReport('computer_click', original, j({ x: 110, y: 200, visual_target: 'Save button' })).notes.join(' '), /changed the point from \(100, 200\) to \(110, 200\)/);
const grid = j({ visual_grid: { name: 'Board', columns: 3, rows: 3, column: 1, row: 1 } });
assert.equal(visualHintReport('computer_click', grid, grid).blocked, true);
assert.equal(visualHintReport('computer_click', grid, j({ x: 5, y: 6, visual_grid: {} })).blocked, false);
const batch = j({ actions: [{ action: 'click', x: 1, y: 2, visual_target: 'Next' }] });
assert.match(visualHintReport('computer_actions', batch, batch).notes.join(' '), /Step 1, visual_target/);

const steps = prepareChangeWaits([
  { tool: 'computer_click', args: { x: 1, y: 2 } },
  { tool: 'wait_for_change', args: { seconds: 3 } },
  { tool: 'computer_click', args: { x: 3, y: 4 } },
], false, undefined);
assert.equal(normalizeBatchStep(steps[0])!.args.wait_for_change, true);
assert.equal(normalizeBatchStep(steps[0])!.args.change_timeout, 3);
assert.equal(normalizeBatchStep(steps[1])!.args.skip_change_wait, true);
assert.equal(normalizeBatchStep(steps[2])!.args.wait_for_change, undefined);

const user = { id: 'u', role: 'user' as const, content: 'Go', timestamp: 1 };
const preliminary = buildChatRows([user], true);
const first: any = { id: 'a1', role: 'assistant', content: 'Checking', reasoning: 'First thought', timestamp: 2, durationMs: 1000, toolCalls: [{ id: 't', name: 'run_command', arguments: '{}', status: 'done' }] };
const second: any = { id: 'a2', role: 'assistant', content: '', reasoning: 'Second thought', timestamp: 1002, isStreaming: true };
const live = buildChatRows([user, first, second], true);
const done = buildChatRows([user, first, { ...second, content: 'Done', isStreaming: false, durationMs: 2000 }], false);
assert.equal(live.length, 2);
assert.equal(preliminary[1].key, live[1].key);
assert.equal(live[1].key, done[1].key);
assert.equal(done[1].active, false);
assert.equal(done[1].message.content, 'Checking' + String.fromCharCode(10,10) + 'Done');
assert.equal(done[1].message.reasoning, 'First thought\n\nSecond thought');
assert.equal(done[1].message.durationMs, 3000);

// Settings migration with a temporary profile and a fake OS key store.
const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autonomous-settings-'));
try {
  const esbuild = require('esbuild');
  const entry = fileURLToPath(new URL('../electron/settingsFile.ts', import.meta.url));
  const built = esbuild.buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron'] });
  const handlers = new Map<string, (...args: any[]) => any>();
  let available = true, decryptFails = false;
  const logs: string[] = [];
  const electron = {
    app: { getPath: () => dir, isReady: () => true },
    ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) },
    safeStorage: {
      isEncryptionAvailable: () => available,
      getSelectedStorageBackend: () => 'basic_text',
      encryptString: (s: string) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
      decryptString: (b: Buffer) => { if (decryptFails) throw new Error('cannot decrypt'); return Buffer.from([...b].map((v) => v ^ 0x5a)).toString(); },
    },
  };
  const Module = require('node:module');
  const m = new Module(entry);
  m.filename = entry;
  m.paths = Module._nodeModulePaths(path.dirname(entry));
  const orig = m.require.bind(m);
  m.require = (id: string) => id === 'electron' ? electron : orig(id);
  m._compile(built.outputFiles[0].text, entry);
  m.exports.registerSettingsFileIpc();
  const file = path.join(dir, 'settings.json');
  const secret = 'test-secret-value';
  const plain = j({ state: { apiKey: secret, model: 'm', inputMode: 'real' }, version: 10 });
  fs.writeFileSync(file, plain);
  const oldError = console.error, oldWarn = console.warn;
  console.error = (...a: unknown[]) => { logs.push(a.join(' ')); };
  console.warn = (...a: unknown[]) => { logs.push(a.join(' ')); };
  try {
    const load = () => j(JSON.parse(handlers.get('settings:load')!()));
    const save = (v: string) => handlers.get('settings:save')!(null, v);
    assert.equal(load(), plain);
    assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false);
    assert.equal(load(), plain);
    assert.equal(m.exports.savedInputMode(), 'real');

    decryptFails = true;
    const failed = JSON.parse(handlers.get('settings:load')!());
    assert.equal(failed.state.model, 'm');
    assert.equal(failed.state.apiKey, '');
    assert.equal(save(j(failed)), true);
    decryptFails = false;
    assert.equal(JSON.parse(load()).state.apiKey, secret);

    available = false;
    assert.equal(save(plain), true);
    assert.equal(JSON.parse(load()).state.apiKey, secret);
    available = true;
    assert.equal(JSON.parse(load()).state.apiKey, secret);
    assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false);

    assert.equal(save('{"apiKey":"' + secret), false);
    assert.equal(JSON.parse(load()).state.apiKey, secret);
    assert.equal(save(j({ state: { apiKey: '', model: 'm' }, version: 10 })), true);
    assert.equal(JSON.parse(load()).state.apiKey, '');
    assert.equal(logs.join('\n').includes(secret), false);
  } finally {
    console.error = oldError;
    console.warn = oldWarn;
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('release-1043 tests passed');
