import assert from 'node:assert/strict';
import { resolveCommandFolder } from '../electron/commandFolder.ts';
import { COMPUTER_TOOL_NAMES, isComputerTool, buildSystemPrompt } from '../electron/agentPrompt.ts';

// run_command folder: no folder -> home; missing chosen folder -> missing.
const home = '/home/perry';
assert.deepEqual(resolveCommandFolder('', { home }), { dir: home, note: 'Commands in this chat run in the user home folder. Computer use is independent of this and uses the computer_* tools.' });
assert.deepEqual(resolveCommandFolder(null, { home }), { dir: home, note: 'Commands in this chat run in the user home folder. Computer use is independent of this and uses the computer_* tools.' });
assert.deepEqual(resolveCommandFolder('/work', { home, isDir: () => true }), { dir: '/work', note: '' });
// A missing chosen folder is never recreated.
const missing = resolveCommandFolder('/gone', { home, isDir: () => false });
assert.equal(missing.missing, true);

// computer_batch must be routed as a computer tool, not through the chat-folder check.
assert.ok((COMPUTER_TOOL_NAMES as readonly string[]).includes('computer_batch'));
assert.equal(isComputerTool('computer_batch'), true);

const on = buildSystemPrompt(null, 'win32', { computer: true, mcp: false });
const off = buildSystemPrompt(null, 'win32', { computer: false, mcp: false });
for (const prompt of [on, off]) {
  assert.doesNotMatch(prompt, /Settings > Computer use/);
  assert.match(prompt, /sidebar footer/);
  assert.match(prompt, /Model and General/);
}
assert.match(on, /visible labels/);
assert.match(on, /side or role/);
assert.match(on, /do not assume a default orientation/);
console.log('command folder, batch routing and prompt tests passed');
