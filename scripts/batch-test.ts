import assert from 'node:assert/strict';
import { normalizeBatchStep, runBatchSteps } from '../electron/batchPlan.ts';

assert.deepEqual(normalizeBatchStep({ tool: 'computer_click', args: { x: 1, y: 2 } }), { tool: 'computer_click', args: { x: 1, y: 2 } });
assert.equal(normalizeBatchStep({ action: 'click', x: 1, y: 2 })?.tool, 'computer_click');
assert.equal(normalizeBatchStep({ tool: 'computer_batch' }), null);
assert.equal(normalizeBatchStep('click'), null);

const calls: string[] = [];
const stop = await runBatchSteps(
  [{ tool: 'computer_click', args: { x: 1 } }, { tool: 'computer_type', args: {} }, { tool: 'computer_wait' }],
  true,
  async (step) => {
    calls.push(step.tool);
    return { ok: step.tool !== 'computer_type', output: step.tool };
  },
);
assert.equal(stop.ok, false);
assert.deepEqual(calls, ['computer_click', 'computer_type']);
assert.ok(stop.lines.includes('Stopped the batch here.'));

const calls2: string[] = [];
const cont = await runBatchSteps(
  [{ tool: 'computer_click' }, { tool: 'nope' }, { tool: 'computer_key' }],
  false,
  async (step) => {
    calls2.push(step.tool);
    return { ok: true, output: 'ok' };
  },
);
assert.equal(cont.ok, false);
assert.deepEqual(calls2, ['computer_click', 'computer_key']);
console.log('batch tests passed');
