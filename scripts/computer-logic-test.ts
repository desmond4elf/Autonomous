import { waitForCondition } from '../electron/computerWait.ts';
import { normalizeOpenTarget } from '../electron/windowsLaunch.ts';
import { normalizeBatchStep, runBatchSteps } from '../electron/batchPlan.ts';
import assert from 'node:assert/strict';
import { staleReason, staleMessage, trimOldImages, IMAGE_PLACEHOLDER, windowAt, targetStaleReason, computerErrorHint } from '../electron/snapshotLogic.ts';

const win = { id: '10', x: 0, y: 0, w: 800, h: 600 };
const snap = { id: 's1', at: 0, window: win, imgW: 1280, imgH: 720 };
assert.equal(staleReason(snap, win, 1280, 720), null);
assert.equal(staleReason(snap, { ...win, x: 2, y: -3 }, 1280, 720), null);
assert.equal(staleReason(snap, { ...win, x: 100 }, 1280, 720), 'moved');
assert.equal(staleReason(snap, { ...win, w: 400 }, 1280, 720), 'resized');
assert.equal(staleReason(snap, { ...win, id: '11' }, 1280, 720), null);
assert.equal(staleReason(snap, win, 1024, 768), 'screen');
assert.equal(staleReason(undefined, win, 1280, 720), 'unknown');
assert.equal(staleReason({ ...snap, window: null }, win, 1280, 720), null);
assert.match(staleMessage('s1', 'moved'), /moved/);

const img = (n: number) => ({ type: 'image_url' as const, image_url: { url: 'img' + n } });
const history = [
  { role: 'user', content: [{ type: 'text' as const, text: 'a' }, img(1)] },
  { role: 'user', content: [img(2), img(3)] },
  { role: 'assistant', content: 'ok' },
  { role: 'user', content: [img(4), img(5)] },
];
const trimmed = trimOldImages(history, 3);
assert.equal(trimmed.removed, 2);
assert.equal(trimmed.kept, 3);
const flat = trimmed.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
assert.equal(flat.filter((p) => p.type === 'image_url').length, 3);
assert.equal(flat.filter((p) => p.type === 'text' && p.text === IMAGE_PLACEHOLDER).length, 2);
assert.equal((history[0].content as { type: string }[])[1].type, 'image_url');
assert.equal(trimOldImages(history, 10).removed, 0);
const upper = { id: '20', x: 100, y: 100, w: 200, h: 200 };
assert.equal(windowAt([upper, win], 150, 150)?.id, '20');
assert.equal(windowAt([upper, win], 50, 50)?.id, '10');
assert.equal(windowAt([upper, win], -1920, 20), undefined);
assert.equal(windowAt([{ ...win, x: -1920 }], -1800, 20)?.id, '10');
assert.equal(targetStaleReason(win, { ...win, state: 'normal' }), null);
assert.equal(targetStaleReason(win, null), 'window');
assert.equal(targetStaleReason(win, { ...win, state: 'minimized' }), 'window');
assert.equal(targetStaleReason(win, { ...win, x: 30 }), 'moved');
assert.equal(targetStaleReason(win, { ...win, h: 30 }), 'resized');
assert.match(computerErrorHint('x and y must be numbers'), /Next:/);
assert.match(computerErrorHint('UAC prompt'), /Next:|user/i);
const uac = computerErrorHint('A Windows UAC dialog is open.');
assert.match(uac, /Ask the user/);

let clock = 0;
let polls = 0;
const tick = async (ms: number) => { clock += ms; };
const waited = await waitForCondition(async () => {
  polls++;
  if (polls === 1) throw new Error('temporary capture failure');
  return polls >= 3;
}, 2000, tick, 400, () => clock);
assert.equal(waited.found, true);
assert.equal(waited.elapsedMs, 800);
const timeout = await waitForCondition(async () => false, 1000, tick, 400, () => clock);
assert.equal(timeout.found, false);
assert.equal(timeout.elapsedMs, 1000);
await assert.rejects(waitForCondition(async () => { throw new Error('Aborted'); }, 1000, tick, 400, () => clock), /Aborted/);

assert.equal(normalizeOpenTarget('www.example.com'), 'https://www.example.com');
assert.equal(normalizeOpenTarget('  notepad  '), 'notepad');
assert.equal(normalizeBatchStep({ action: 'window', args: { action: 'list' } })?.tool, 'computer_window');
assert.equal(normalizeBatchStep({ action: 'clipboard', args: { action: 'read' } })?.tool, 'computer_clipboard');
let calls = 0;
const recovered = await runBatchSteps([{ action: 'click' }, { action: 'wait' }], false, async () => {
  calls++;
  if (calls === 1) throw new Error('temporary failure');
  return { ok: true, output: 'ok' };
});
assert.equal(calls, 2);
assert.equal(recovered.ok, false);

console.log('snapshot/trim tests passed');
