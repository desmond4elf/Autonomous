import { apiAuthHeaders } from './apiRequest';

type Obj = Record<string, unknown>;
export interface GroundTarget {
  gridDescription?: string;
  gridAction?: string;
  description: string;
  action: string;
  apply: (x: number, y: number, box?: { x1: number; y1: number; x2: number; y2: number }, cell?: boolean) => void;
  container: Obj;
}

const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export function usesNativeNormalizedCoordinates(model: string): boolean {
  const m = model.toLowerCase();
  const match = /qwen[\s._-]*(\d+(?:\.\d+)?)/.exec(m);
  if (!match) return false;
  const version = Number(match[1]);
  return version >= 3.5 || (version >= 3 && /vl|omni/.test(m));
}

function canonical(name: string): string {
  const n = name.trim().toLowerCase();
  return n.startsWith('computer_') ? n : 'computer_' + n;
}

/** Collects pointer targets from a copy of the model's arguments. */
export function collectGroundTargets(name: string, args: Obj, automatic: boolean): GroundTarget[] {
  const out: GroundTarget[] = [];
  const visit = (toolName: string, a: Obj): void => {
    const tool = canonical(toolName);
    const add = (field: string, x: string, y: string, part: string) => {
      const desc = typeof a[field] === 'string' ? String(a[field]).trim() : '';
      const hasPoint = a[x] !== undefined && a[y] !== undefined;
      const gridName = field === 'visual_start' ? 'visual_start_grid' : field === 'visual_end' ? 'visual_end_grid' : 'visual_grid';
      const grid = a[gridName] ?? (field === 'visual_start' ? a.visual_grid : undefined);
      if (!desc && !(automatic && hasPoint) && !isObj(grid)) return;
      if (isObj(grid) && typeof grid.name === 'string' && grid.name.trim()) {
        const columns = Number(grid.columns), rows = Number(grid.rows);
        const column = Number(grid.column), row = Number(grid.row);
        if ([columns, rows, column, row].every((v) => Number.isInteger(v) && v > 0) && column <= columns && row <= rows) {
          out.push({
            description: grid.name.trim(),
            action: 'locate the entire grid, excluding any labels outside its cells',
            gridDescription: desc || (grid.name.trim() + ', column ' + column + ' counted from the left, row ' + row + ' counted from the top'),
            gridAction: tool.replace(/^computer_/, '') + (part ? ' ' + part : ''),
            container: a,
            apply: (nx, ny, box, cell) => {
              if (cell) { a[x] = nx; a[y] = ny; return; }
              if (!box) return;
              a[x] = Math.round(box.x1 + (box.x2 - box.x1) * (column - 0.5) / columns);
              a[y] = Math.round(box.y1 + (box.y2 - box.y1) * (row - 0.5) / rows);
            },
          });
          return;
        }
      }
      out.push({
        description: desc,
        action: tool.replace(/^computer_/, '') + (part ? ' ' + part : ''),
        container: a,
        apply: (nx, ny) => { a[x] = nx; a[y] = ny; },
      });
    };
    if (tool === 'computer_drag') {
      add('visual_start', 'x1', 'y1', 'start');
      add('visual_end', 'x2', 'y2', 'end');
    } else if (['computer_click', 'computer_double_click', 'computer_right_click', 'computer_move', 'computer_scroll', 'computer_type', 'computer_clipboard'].includes(tool)) {
      add('visual_target', 'x', 'y', '');
    }
  };
  const top = canonical(name);
  if (top === 'computer_actions' || top === 'computer_batch') {
    const steps = top === 'computer_actions' ? args.actions : args.steps;
    if (!Array.isArray(steps)) return out;
    const summarize = (step: unknown): string => {
      if (!isObj(step)) return String(step ?? '');
      const a = isObj(step.args) ? step.args : step;
      const t = String(step.tool ?? step.action ?? step.type ?? '').replace(/^computer_/, '');
      const details: string[] = [];
      for (const k of ['keys', 'key', 'visual_target', 'visual_start', 'visual_end', 'target', 'window', 'reason']) {
        if (typeof a[k] === 'string' && String(a[k]).trim()) details.push(k + '=' + String(a[k]).slice(0, 160));
      }
      if (typeof a.text === 'string') details.push('text=' + a.text.slice(0, 100));
      if (t === 'clipboard' && typeof a.action === 'string') details.push(a.action);
      if (typeof a.x === 'number' && typeof a.y === 'number') details.push('point=' + a.x + ',' + a.y);
      return t + (details.length ? '(' + details.join(', ') + ')' : '');
    };
    steps.forEach((step, i) => {
      if (!isObj(step)) return;
      const t = String(step.tool ?? step.action ?? step.type ?? '');
      const before = out.length;
      visit(t, isObj(step.args) ? step.args : step);
      for (const target of out.slice(before)) {
        if (!target.description) {
          target.action += ' [batch step ' + (i + 1) + '; previous steps: ' +
            (steps.slice(Math.max(0, i - 3), i).map(summarize).join('; ') || 'none') +
            '; next steps: ' + (steps.slice(i + 1, i + 4).map(summarize).join('; ') || 'none') + ']';
        }
      }
    });
  } else visit(top, args);
  return out;
}

export function parseGrounding(content: string, targets: { description: string }[], returnBoxes = false): (number[] | null)[] {
  const result: (number[] | null)[] = targets.map(() => null);
  const clean = content.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const startArray = clean.indexOf('[');
  const startObject = clean.indexOf('{');
  let parsed: unknown = null;
  try {
    if (startArray >= 0 && (startObject < 0 || startArray < startObject)) {
      parsed = JSON.parse(clean.slice(startArray, clean.lastIndexOf(']') + 1));
    } else if (startObject >= 0) {
      parsed = JSON.parse(clean.slice(startObject, clean.lastIndexOf('}') + 1));
    }
  } catch { return result; }

  let list: unknown[] = [];
  if (Array.isArray(parsed)) list = parsed;
  else if (isObj(parsed)) {
    if (Array.isArray(parsed.targets)) list = parsed.targets;
    else if (Array.isArray(parsed.results)) list = parsed.results;
    else list = Object.entries(parsed).map(([k, v]) => isObj(v) ? { index: Number(k), ...v } :
      Array.isArray(v) ? { index: Number(k), bbox_2d: v } : v);
  }

  list.forEach((item, i) => {
    if (!isObj(item)) return;
    let index = -1;
    const given = item.index ?? item.id;
    if (given !== undefined && Number.isInteger(Number(given))) index = Number(given) - 1;
    else if (typeof item.label === 'string') {
      const label = item.label.trim().toLowerCase();
      index = targets.findIndex((t, j) => !result[j] && t.description.trim().toLowerCase() === label);
      if (index < 0 && list.length === targets.length) index = i;
    } else if (list.length === targets.length) index = i;
    if (index < 0 || index >= targets.length) return;

    const box = item.bbox_2d ?? item.bbox ?? item.box;
    const point = item.point_2d ?? item.point ?? item.center;
    const valid = (v: unknown): v is number[] => Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n));
    if (valid(box) && box.length === 4 && box[2] >= box[0] && box[3] >= box[1]) {
      result[index] = returnBoxes ? box.slice() : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    } else if (valid(point) && point.length === 2) {
      result[index] = returnBoxes ? [point[0], point[1], point[0], point[1]] : [point[0], point[1]];
    }
  });
  return result;
}

export function parseGridGrounding(content: string, count: number, descriptions: string[] = []): (number[] | null)[] {
  const result: (number[] | null)[] = Array.from({ length: count }, () => null);
  const clean = content.replace(/<think>[\s\S]*?<\/think>/gi, '');
  let data: unknown;
  try { data = JSON.parse(clean.slice(clean.indexOf('{'), clean.lastIndexOf('}') + 1)); }
  catch { return result; }
  if (!isObj(data) || data.is_grid !== true) return result;
  const box = data.bbox_2d;
  if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => typeof v === 'number' && Number.isFinite(v))) return result;
  const [x1, y1, x2, y2] = box as number[];
  if (x2 <= x1 || y2 <= y1) return result;
  let columns = data.columns, rows = data.rows;
  const labels = (v: unknown): v is (string | number)[] => Array.isArray(v) && v.length > 0 && v.length <= 200 &&
    v.every((x) => typeof x === 'string' || typeof x === 'number');
  if (!labels(columns) || !labels(rows) || !Array.isArray(data.targets)) return result;
  const norm = (v: unknown): string => String(v ?? '').trim().toLowerCase();
  const orient = (axis: (string | number)[], start: unknown, end: unknown): (string | number)[] | null => {
    if (axis.length < 2) return axis;
    const first = start === undefined || start === null ? '' : norm(start);
    const last = end === undefined || end === null ? '' : norm(end);
    if (!first && !last) return axis;
    if ((first && first === norm(axis[0])) || (!first && last === norm(axis[axis.length - 1]))) {
      if (!last || last === norm(axis[axis.length - 1])) return axis;
      return null;
    }
    const reversed = axis.slice().reverse();
    if ((first && first === norm(reversed[0])) || (!first && last === norm(reversed[reversed.length - 1]))) {
      if (!last || last === norm(reversed[reversed.length - 1])) return reversed;
    }
    return null;
  };
  const edge = (name: string, key: string): unknown => {
    const d = data as Obj;
    const e = d[name];
    return isObj(e) ? e[key] : undefined;
  };
  const orientedColumns = orient(columns, edge('left_edge', 'column'), edge('right_edge', 'column'));
  const orientedRows = orient(rows, edge('top_edge', 'row'), edge('bottom_edge', 'row'));
  if (!orientedColumns || !orientedRows) return result;
  columns = orientedColumns;
  rows = orientedRows;
  const orientedC: (string | number)[] = orientedColumns;
  const orientedR: (string | number)[] = orientedRows;
  const find = (axis: (string | number)[], value: unknown): number => {
    if (typeof value !== 'string' && typeof value !== 'number') return -1;
    const wanted = String(value).trim().toLowerCase();
    const matches = axis.map((x, i) => String(x).trim().toLowerCase() === wanted ? i : -1).filter((i) => i >= 0);
    return matches.length === 1 ? matches[0] : -1;
  };
  for (const t of data.targets) {
    if (!isObj(t)) continue;
    const index = Number(t.index) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= count) continue;
    let c = find(orientedC, t.column), row = find(orientedR, t.row);
    // A single explicit cell identifier, such as a column letter followed by a row number,
    // takes precedence over the model's interpretation of that same target.
    const description = descriptions[index] || '';
    if (description && !/\b(left|right|above|below|next|beside|near|adjacent|between|before|after|from|to)\b/i.test(description)) {
      const tokens = new Set(description.toLowerCase().match(/[a-z0-9]+(?:[-_:][a-z0-9]+)?/g) || []);
      const matches: [number, number][] = [];
      orientedC.forEach((col, ci) => orientedR.forEach((rw, ri) => {
        const x = norm(col), y = norm(rw);
        if (!/^[a-z0-9]+$/.test(x) || !/^[a-z0-9]+$/.test(y)) return;
        const mixed = (/[a-z]/.test(x) && /^[0-9]+$/.test(y)) || (/[a-z]/.test(y) && /^[0-9]+$/.test(x));
        if (mixed && (tokens.has(x + y) || tokens.has(x + y.replace(/^0+/, '')))) matches.push([ci, ri]);
      }));
      if (matches.length === 1) [c, row] = matches[0];
    }
    if (c < 0 || row < 0) continue;
    const w = (x2 - x1) / orientedC.length, h = (y2 - y1) / orientedR.length;
    result[index] = [x1 + c * w, y1 + row * h, x1 + (c + 1) * w, y1 + (row + 1) * h];
  }
  return result;
}

export interface GroundRequest {
  endpoint: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  image: string;
  width: number;
  height: number;
  targets: { description: string; action: string; gridDescription?: string; gridAction?: string; sequence?: string }[];
  intent: string;
  gridContext?: string;
  signal: AbortSignal;
}

export async function locateVisualTargets(r: GroundRequest): Promise<({ x: number; y: number; box: { x1: number; y1: number; x2: number; y2: number }; cell?: boolean } | null)[]> {
  const normalized = usesNativeNormalizedCoordinates(r.model);
  const coordinates = normalized
    ? 'Use normalized coordinates from 0 to 1000 relative to the whole image: [0,0] is the top-left and [1000,1000] is the bottom-right.'
    : 'Use absolute pixel coordinates of the ' + r.width + 'x' + r.height + ' image: [0,0] is the top-left.';
  const list = r.targets.map((t, i) => (i + 1) + '. ' + t.action + (t.description ? ': ' + t.description : '')).join('\n');
  const prompt =
    (r.intent ? 'Context from the controlling assistant:\n' + r.intent + '\n\n' : '') +
    'Locate the target of each action in this image:\n' + list;
  const system =
    'You are a visual grounding system. Find each target in the screenshot. ' +
    'Return only a JSON array with one object per target: {"index": 1, "bbox_2d": [x1, y1, x2, y2]}. ' +
    coordinates + ' ' +
    'The bounding box must tightly enclose the individual target, such as one control, one object or one cell. ' +
    'For cells in a regular grid, locate the outer edges of the whole grid and count rows and columns from its visible labels to determine the cell. ' +
    'If a target is not visible, return {"index": 1, "bbox_2d": null}. Keep the same index numbers.';

  const normalizedBox = (p: number[]) => ({
    x1: normalized ? p[0] / 1000 * r.width : p[0],
    y1: normalized ? p[1] / 1000 * r.height : p[1],
    x2: normalized ? p[2] / 1000 * r.width : p[2],
    y2: normalized ? p[3] / 1000 * r.height : p[3],
  });
  const toPoint = (p: number[] | null, cell = false): { x: number; y: number; box: { x1: number; y1: number; x2: number; y2: number }; cell?: boolean } | null => {
    if (!p) return null;
    const box = normalizedBox(p);
    const x = (box.x1 + box.x2) / 2;
    const y = (box.y1 + box.y2) / 2;
    if (x < 0 || y < 0 || x > r.width || y > r.height) return null;
    return { x: Math.min(r.width - 1, Math.round(x)), y: Math.min(r.height - 1, Math.round(y)), box, ...(cell ? { cell: true } : {}) };
  };
  const ask = async (instructions: string, text: string): Promise<string> => {
    const messages = [
      { role: 'system', content: instructions },
      { role: 'user', content: [
        { type: 'image_url', image_url: { url: r.image } },
        { type: 'text', text },
      ] },
    ];
    const send = async (extra: Record<string, unknown>) => fetch(r.endpoint, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...apiAuthHeaders(r.apiKey) },
      body: JSON.stringify({ model: r.model, messages, temperature: 0, max_tokens: 4000, ...extra }),
      signal: AbortSignal.any([r.signal, AbortSignal.timeout(20000)]),
    });
    const disabled: Record<string, unknown> = /qwen/i.test(r.model) &&
      !/api\.openai\.com|anthropic\.com/.test(r.baseUrl.toLowerCase()) ? { reasoning_effort: 'none' } : {};
    let response = await send(disabled);
    if (!response.ok && (response.status === 400 || response.status === 422) && Object.keys(disabled).length) {
      await response.body?.cancel().catch(() => undefined);
      response = await send({});
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('Visual location request failed (' + response.status + ').');
    }
    const data = await response.json() as { choices?: { message?: { content?: unknown } }[] };
    const content = data.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : '';
  };

  // Identify labelled grids without relying on the controlling model to count image rows.
  const explicitlyGrid = r.targets.map((t) => t.action.startsWith('locate the entire grid'));
  const gridTargets = r.targets.map((t) => t.gridDescription || t.description);
  const gridWords = /(?:grid|board|cell|square|table|spreadsheet|calendar|matrix|matrices|\brows?\b|\bcolumns?\b|\btiles?\b|[a-z][0-9]{1,2}\b)/i;
  const gridRelevant = r.targets.some((t, i) => explicitlyGrid[i] || gridWords.test(gridTargets[i])) ||
    (/grid|board|cell|square|table|spreadsheet|calendar|matrix/i.test(r.gridContext || r.intent));
  const gridInstructions =
    'Describe the regular grid containing the requested targets. Return only JSON with this structure: ' +
    '{"is_grid":true,"bbox_2d":[x1,y1,x2,y2],"top_edge":{"row":"..."},"bottom_edge":{"row":"..."},"left_edge":{"column":"..."},"right_edge":{"column":"..."},"columns":["..."],"rows":["..."],"targets":[{"index":1,"column":"...","row":"..."}]}. ' +
    'bbox_2d must cover exactly the grid cells, excluding outside labels. ' + coordinates + ' ' +
    'First read the actual labels visible at the four edges of the image: top_edge is the row whose cells are highest on the screen; bottom_edge is the row whose cells are lowest on the screen; left_edge and right_edge are the outermost columns. ' +
    'List every column and row. Use the labels printed along the grid axes if available; otherwise use positional numbers starting at 1. ' +
    'The columns list must start with left_edge and end with right_edge. The rows list must start with top_edge and end with bottom_edge. Do not reorder labels into a logical or natural order that differs from the displayed image. ' +
    'For each target, give its column label and row label, which must match the listed labels. ' +
    'Omit targets that are not individual cells or objects within a single cell of this grid. ' +
    'If the targets are not arranged in a regular grid, return {"is_grid":false}.';
  const gridContext = r.intent || r.gridContext || '';
  const gridText = (gridContext ? 'Context from the controlling assistant:\n' + gridContext + '\n\n' : '') +
    'Targets:\n' + r.targets.map((t, i) => (i + 1) + '. ' +
      (explicitlyGrid[i] ? t.gridAction || 'locate the cell' : t.action) + ': ' + gridTargets[i]).join('\n');

  const gridPromise = gridRelevant
    ? ask(gridInstructions, gridText).then((text) => parseGridGrounding(text, r.targets.length, gridTargets)).catch((e) => {
        if (r.signal.aborted) throw e;
        return r.targets.map(() => null);
      })
    : Promise.resolve(r.targets.map(() => null as number[] | null));
  const grid = await gridPromise;
  if (grid.every((p) => p !== null)) return grid.map((p) => toPoint(p, true));

  let parsed: (number[] | null)[];
  try {
    parsed = parseGrounding(await ask(system, prompt), r.targets, true);
  } catch (e) {
    if (r.signal.aborted) throw e;
    if (grid.some((p) => p !== null)) return grid.map((p) => toPoint(p, true));
    throw e;
  }
  return parsed.map((p, i) => grid[i] ? toPoint(grid[i], true) : toPoint(p));
}

/** Infer descriptions for coordinate-only actions so each action can be tied to its intended window. */
export async function inferTargetDescriptions(
  r: Pick<GroundRequest, 'endpoint' | 'apiKey' | 'baseUrl' | 'model' | 'signal'> & {
    image?: string;
    targets: { action: string; description: string }[];
    context: string;
    windows: string[];
  },
): Promise<(string | null)[]> {
  const result: (string | null)[] = r.targets.map(() => null);
  const system =
    'Determine the intended target of each desktop action. Use the controlling assistant\'s latest reasoning and the sequence of actions. ' +
    'Return only a JSON array: [{"index":1,"description":"..."}]. ' +
    'Start each description with the exact title of the application window that should receive that action, followed by the specific control or object. ' +
    'Format: <window title>: <specific target>. Different actions in the sequence can target different windows. ' +
    'Do not include pixel coordinates.';
  const text =
    'Open windows:\n' + r.windows.map((w) => '- ' + w).join('\n') +
    '\n\nContext:\n' + r.context +
    '\n\nActions:\n' + r.targets.map((t, i) => (i + 1) + '. ' + t.action + (t.description ? ': ' + t.description : '')).join('\n');
  const content = r.image
    ? [{ type: 'image_url', image_url: { url: r.image } }, { type: 'text', text }]
    : text;
  const disabled: Record<string, unknown> = /qwen/i.test(r.model) &&
    !/api\.openai\.com|anthropic\.com/.test(r.baseUrl.toLowerCase()) ? { reasoning_effort: 'none' } : {};
  const send = (extra: Record<string, unknown>) => fetch(r.endpoint, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...apiAuthHeaders(r.apiKey) },
    body: JSON.stringify({
      model: r.model, temperature: 0, max_tokens: 1500,
      messages: [{ role: 'system', content: system }, { role: 'user', content }],
      ...extra,
    }),
    signal: AbortSignal.any([r.signal, AbortSignal.timeout(20000)]),
  });
  let response = await send(disabled);
  if (!response.ok && (response.status === 400 || response.status === 422) && Object.keys(disabled).length) {
    await response.body?.cancel().catch(() => undefined);
    response = await send({});
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Target description request failed (' + response.status + ').');
  }
  const data = await response.json() as { choices?: { message?: { content?: unknown } }[] };
  const raw = data.choices?.[0]?.message?.content;
  if (typeof raw !== 'string') return result;
  const clean = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  let parsed: unknown;
  try { parsed = JSON.parse(clean.slice(clean.indexOf('['), clean.lastIndexOf(']') + 1)); }
  catch { return result; }
  if (!Array.isArray(parsed)) return result;
  parsed.forEach((item, i) => {
    if (!isObj(item) || typeof item.description !== 'string') return;
    const index = item.index === undefined ? i : Number(item.index) - 1;
    if (Number.isInteger(index) && index >= 0 && index < result.length && item.description.trim()) {
      result[index] = item.description.trim();
    }
  });
  return result;
}

export interface VisualHintReport {
  notes: string[];
  blocked: boolean;
}

/** State explicitly what happened to every visual hint the model supplied. */
export function visualHintReport(
  name: string,
  originalText: string,
  finalText: string,
  details: string[] = [],
): VisualHintReport {
  const notes: string[] = [];
  let missing = false;
  if (!name.startsWith('computer_')) return { notes, blocked: false };
  let original: unknown, final: unknown;
  try {
    original = JSON.parse(originalText || '{}');
    final = JSON.parse(finalText || '{}');
  } catch {
    return { notes, blocked: false };
  }
  const fmt = (x: unknown, y: unknown) => '(' + String(x) + ', ' + String(y) + ')';
  const has = (x: unknown, y: unknown) => x !== undefined && y !== undefined && x !== null && y !== null &&
    Number.isFinite(Number(x)) && Number.isFinite(Number(y));
  const visit = (toolName: string, a: unknown, b: unknown, prefix: string) => {
    if (!isObj(a)) return;
    const f = isObj(b) ? b : a;
    const tool = canonical(toolName);
    const parts = tool === 'computer_drag'
      ? [
          { target: 'visual_start', grid: a.visual_start_grid !== undefined ? 'visual_start_grid' : 'visual_grid', x: 'x1', y: 'y1' },
          { target: 'visual_end', grid: 'visual_end_grid', x: 'x2', y: 'y2' },
        ]
      : [{ target: 'visual_target', grid: 'visual_grid', x: 'x', y: 'y' }];
    for (const part of parts) {
      const suppliedTarget = typeof a[part.target] === 'string' && String(a[part.target]).trim() !== '';
      const suppliedGrid = a[part.grid] !== undefined && a[part.grid] !== null;
      if (!suppliedTarget && !suppliedGrid) continue;
      const labels = [suppliedTarget ? part.target : '', suppliedGrid ? part.grid : ''].filter(Boolean).join(' and ');
      const before = has(a[part.x], a[part.y]);
      const after = has(f[part.x], f[part.y]);
      let text = prefix + labels + ': ';
      if (!after) {
        text += suppliedGrid
          ? 'the requested grid cell could not be resolved and no coordinates were given. Not done. Give IMAGE pixel coordinates or correct the grid description.'
          : 'the visual hint could not be resolved and no coordinates were given. Not done. Give IMAGE pixel coordinates.';
        missing = true;
      } else if (!before) {
        text += 'located ' + fmt(f[part.x], f[part.y]) + ' in image pixels and used that point.';
      } else if (Number(a[part.x]) !== Number(f[part.x]) || Number(a[part.y]) !== Number(f[part.y])) {
        text += 'changed the point from ' + fmt(a[part.x], a[part.y]) + ' to ' + fmt(f[part.x], f[part.y]) + ' in image pixels.';
      } else {
        text += 'used your coordinates as given ' + fmt(a[part.x], a[part.y]) + '; visual hint not applied.' +
          (a.trust_coordinates === true ? ' trust_coordinates was true.' :
            ' Omit the coordinates to make the application locate the hint, or use a visual hint only to name the window.');
      }
      notes.push(text);
    }
  };
  if (isObj(original)) {
    const stepsKey = name === 'computer_actions' ? 'actions' : name === 'computer_batch' ? 'steps' : '';
    if (stepsKey) {
      const a = original[stepsKey];
      const b = isObj(final) ? final[stepsKey] : null;
      if (Array.isArray(a)) a.forEach((step, i) => {
        if (!isObj(step)) return;
        const other = Array.isArray(b) && isObj(b[i]) ? b[i] as Obj : step;
        const tool = String(step.tool ?? step.action ?? step.type ?? '');
        visit(tool, isObj(step.args) ? step.args : step, isObj(other.args) ? other.args : other, 'Step ' + (i + 1) + ', ');
      });
    } else visit(name, original, final, '');
  }
  return { notes: notes.length ? [...notes, ...details] : [], blocked: missing };
}

export function validGrid(grid: unknown): boolean {
  if (!isObj(grid) || typeof grid.name !== 'string' || !grid.name.trim()) return false;
  const values = [grid.columns, grid.rows, grid.column, grid.row].map(Number);
  return values.every((v) => Number.isInteger(v) && v > 0) && values[2] <= values[0] && values[3] <= values[1];
}
