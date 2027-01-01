import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));

function load(relative: string): any {
  const entry = path.join(root, relative);
  const out = require('esbuild').buildSync({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: 'node',
    absWorkingDir: root,
    packages: 'external',
    format: 'cjs',
    jsx: 'automatic',
    alias: { '@': path.join(root, 'src') },
  });
  const Module = require('node:module');
  const m = new Module(entry);
  m.filename = entry;
  m.paths = Module._nodeModulePaths(root);
  m._compile(out.outputFiles[0].text, entry);
  return m.exports;
}

const { useChat } = load('src/store/chatStore.ts');
const { placeFloating } = load('src/components/sidebar/ChatContextMenu.tsx');

function session(id: string, updatedAt: number) {
  return { id, title: id, messages: [], createdAt: updatedAt, updatedAt };
}

// Sidebar order: newest, middle, oldest. Storage order differs.
useChat.getState().hydrate([session('middle', 2), session('oldest', 1), session('newest', 3)]);
useChat.getState().setActiveSession('newest');
useChat.getState().renameSession('newest', '  Renamed  ');
assert.equal(useChat.getState().sessions.find((s: any) => s.id === 'newest').title, 'Renamed');
useChat.getState().renameSession('newest', '   ');
assert.equal(useChat.getState().sessions.find((s: any) => s.id === 'newest').title, 'Renamed');

useChat.getState().deleteSession('middle');
assert.equal(useChat.getState().activeSessionId, 'newest');
assert.deepEqual(useChat.getState().sessions.map((s: any) => s.id), ['oldest', 'newest']);

useChat.getState().deleteSession('newest');
assert.equal(useChat.getState().activeSessionId, 'oldest');

useChat.getState().hydrate([session('newest', 3), session('oldest', 1)]);
useChat.getState().setActiveSession('oldest');
useChat.getState().deleteSession('oldest');
assert.equal(useChat.getState().activeSessionId, 'newest');

useChat.getState().deleteSession('newest');
const last = useChat.getState();
assert.equal(last.sessions.length, 1);
assert.equal(last.sessions[0].title, 'New Chat');
assert.equal(last.activeSessionId, last.sessions[0].id);
assert.notEqual(last.activeSessionId, 'newest');

assert.deepEqual(placeFloating(20, 30, 160, 80, 800, 600), { left: 20, top: 30 });
assert.deepEqual(placeFloating(790, 590, 160, 80, 800, 600), { left: 630, top: 510 });
for (const [x, y] of [[0, 0], [-10, -10], [800, 10], [10, 600], [100, 300]]) {
  const p = placeFloating(x, y, 160, 80, 200, 320);
  assert.ok(p.left >= 8 && p.top >= 8 && p.left + 160 <= 192 && p.top + 80 <= 312);
}

console.log('chat context menu tests passed');
