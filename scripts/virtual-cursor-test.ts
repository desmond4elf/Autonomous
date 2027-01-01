import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const entry = fileURLToPath(new URL('../electron/virtualCursor.ts', import.meta.url));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Options = { width: number; height: number };
class FakeWindow {
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  visible = false;
  destroyed = false;
  ignored = false;
  top = false;
  protected = false;
  hides = 0;
  scripts: string[] = [];
  handlers: Record<string, () => void> = {};
  webContents = {
    on: (name: string, fn: () => void) => { this.handlers[name] = fn; },
    executeJavaScript: async (code: string) => { this.scripts.push(code); },
  };
  constructor(options: Options) { this.bounds.width = options.width; this.bounds.height = options.height; windows.push(this); }
  setIgnoreMouseEvents(value: boolean) { this.ignored = value; }
  setAlwaysOnTop(value: boolean) { this.top = value; }
  setContentProtection(value: boolean) { this.protected = value; }
  setVisibleOnAllWorkspaces() {}
  async loadURL() { this.handlers['did-finish-load']?.(); }
  on() {}
  setBounds(bounds: FakeWindow['bounds']) { this.bounds = { ...bounds }; }
  showInactive() { this.visible = true; }
  hide() { this.visible = false; this.hides += 1; }
  isVisible() { return this.visible; }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.visible = false; }
}
const windows: FakeWindow[] = [];
const electron = {
  BrowserWindow: FakeWindow,
  screen: { screenToDipPoint: (p: { x: number; y: number }) => ({ x: p.x / 2, y: p.y / 2 }) },
};

function setPlatform(platform: string, version: string): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  (process as any).getSystemVersion = () => version;
}

function load(): any {
  const out = require('esbuild').buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron'] });
  const Module = require('node:module');
  const m = new Module(entry);
  m.filename = entry;
  m.paths = Module._nodeModulePaths(fileURLToPath(new URL('..', import.meta.url)));
  const original = m.require.bind(m);
  m.require = (id: string) => (id === 'electron' ? electron : original(id));
  m._compile(out.outputFiles[0].text, entry);
  return m.exports;
}

async function main(): Promise<void> {
  const realPlatform = process.platform;
  const realVersion = (process as any).getSystemVersion;
  try {
    const text = fs.readFileSync(entry, 'utf8');
    assert.doesNotMatch(text, /ff3df0|magenta|pink|255,\s*0,\s*255|255,\s*61,\s*240/i);
    assert.match(text, /class="sparks"/);
    assert.doesNotMatch(text, /class="ripple"/);
    assert.match(text, /fill="rgba\(108,92,231,\.9\)"/);
    const theme = require(fileURLToPath(new URL('../tailwind.config.cjs', import.meta.url)));
    assert.equal(theme.theme.extend.colors.accent.purple, '#6c5ce7');

    for (const [platform, version, excluded] of [
      ['win32', '10.0.26300', true],
      ['win32', '10.0.19041', true],
      ['win32', '10.0.18363', false],
      ['darwin', '14.0', true],
      ['linux', '6.0', false],
    ] as const) {
      setPlatform(platform, version);
      const c = load();
      const controller = new AbortController();
      const run = c.createVirtualCursorRun(controller.signal);
      const scale = platform === 'win32' ? 2 : 1;
      run.use(() => c.showVirtualCursor(200 * scale, 300 * scale, true));
      const w = windows[windows.length - 1];
      const tip = () => ({ x: w.bounds.x + w.bounds.width / 2, y: w.bounds.y + w.bounds.height / 2 });
      assert.deepEqual(tip(), { x: 200, y: 300 });
      assert.equal(w.visible, true);
      assert.equal(w.ignored, true);
      assert.equal(w.top, true);
      assert.equal(w.protected, true);
      assert.ok(w.scripts.some((s) => s.includes('eaRipple')));

      run.use(() => c.showVirtualCursor(400 * scale, 500 * scale, false));
      await sleep(60);
      const middle = tip();
      assert.ok(middle.x > 200 && middle.x < 400, JSON.stringify(middle));
      await sleep(160);
      assert.deepEqual(tip(), { x: 400, y: 500 });

      await c.withoutVirtualCursor(async () => { assert.equal(w.visible, excluded); });
      assert.equal(w.visible, true);
      assert.equal(w.hides, excluded ? 0 : 1);

      // An unrelated run ending does not hide this run's cursor.
      c.createVirtualCursorRun(new AbortController().signal).end();
      assert.equal(w.visible, true);

      controller.abort();
      assert.equal(w.visible, false);
      run.use(() => c.showVirtualCursor(10, 10, true));
      assert.equal(w.visible, false, 'late actions must not show the cursor again');

      const next = c.createVirtualCursorRun(new AbortController().signal);
      next.use(() => c.showVirtualCursor(20 * scale, 30 * scale, false));
      assert.equal(w.visible, true);
      next.end();
      assert.equal(w.visible, false);

      c.showVirtualCursor(20 * scale, 30 * scale, false);
      c.destroyVirtualCursor();
      assert.equal(w.destroyed, true);
    }
  } finally {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
    (process as any).getSystemVersion = realVersion;
  }
  console.log('virtual cursor tests passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
