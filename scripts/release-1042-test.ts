import assert from 'node:assert/strict';
import { parseGridGrounding } from '../electron/visualGrounding.ts';
import { thinkingOffSupported } from '../electron/shared.ts';

// 8x8 board from (100,100) to (500,500): each cell is 50 px. e2 is column 5, row 7 from the top when rank 8 is on top.
const grid = JSON.stringify({
  is_grid: true,
  bbox_2d: [100, 100, 500, 500],
  columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
  rows: ['8', '7', '6', '5', '4', '3', '2', '1'],
  left_edge: { column: 'a' }, right_edge: { column: 'h' },
  top_edge: { row: '8' }, bottom_edge: { row: '1' },
  targets: [{ index: 1, column: 'e', row: '2' }, { index: 2, column: 'g', row: '1' }],
});
const cells = parseGridGrounding(grid, 2, ['e2', 'g1']);
assert.ok(cells[0] && cells[1]);
const center = (b: number[]) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
assert.deepEqual(center(cells[0]!), [325, 425]);
assert.deepEqual(center(cells[1]!), [425, 475]);
for (const b of cells) {
  const [x, y] = center(b!);
  assert.ok(x > 100 && x < 500 && y > 100 && y < 500, 'cell center inside grid');
}
// Black at the bottom: rows run 1..8 from the top, columns h..a from the left.
const flipped = JSON.stringify({
  is_grid: true,
  bbox_2d: [100, 100, 500, 500],
  columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
  rows: ['8', '7', '6', '5', '4', '3', '2', '1'],
  left_edge: { column: 'h' }, right_edge: { column: 'a' },
  top_edge: { row: '1' }, bottom_edge: { row: '8' },
  targets: [{ index: 1, column: 'e', row: '2' }],
});
const f = parseGridGrounding(flipped, 1, ['e2']);
assert.ok(f[0]);
assert.deepEqual(center(f[0]!), [275, 175]);

assert.equal(thinkingOffSupported('https://api.x.ai/v1', 'grok-4.7'), false);
assert.equal(thinkingOffSupported('https://api.x.ai/v1', 'grok-3-mini'), true);
assert.equal(thinkingOffSupported('http://localhost:11434/v1', 'qwen3.5:122b'), true);
console.log('release-1042 tests passed');
