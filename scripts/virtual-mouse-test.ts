import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSystemPrompt } from '../electron/agentPrompt.ts';

const on = buildSystemPrompt(null, 'win32', { computer: true, mcp: false });
assert.doesNotMatch(on, /chess|board game|piece|opponent|files a-h|ranks 1-8|side at the bottom/i);
assert.match(on, /Computer-use playbook: observe, act directly on the target, verify, recover/);
assert.match(on, /determine its orientation and read its visible labels/);
assert.match(on, /actual position and window reported in the tool result against the intended target/);
assert.match(on, /act only on the user's behalf for that side or role/);
assert.match(on, /To type somewhere, click that field, then type/);

const tools = readFileSync(new URL('../electron/computerTools.ts', import.meta.url), 'utf8');
// Background-only input remains available; only keyboard actions use the pixel-effect fallback.
assert.match(tools, /const checkEffect = kind === 'keyboard'/);
assert.doesNotMatch(tools, /Background input had no visible effect, so real input was used instead/);
assert.match(tools, /Input: background/);
assert.match(tools, /dragOutcome\.note/);
assert.match(tools, /outcome\.note/);
assert.doesNotMatch(on, /grounding|_target tools|computer_(click|drag|scroll|type)_target/i);
assert.match(on, /Never say that you cannot do something before trying the available alternatives/);
const cursor = readFileSync(new URL('../electron/virtualCursor.ts', import.meta.url), 'utf8');
assert.match(cursor, /setIgnoreMouseEvents\(true/);
assert.match(cursor, /setContentProtection\(true\)/);
assert.match(cursor, /withoutVirtualCursor/);
console.log('virtual mouse and general prompt tests passed');
