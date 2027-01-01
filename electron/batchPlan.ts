// Pure helpers for computer_batch, unit-testable without Electron.

export const BATCH_TOOLS = new Set([
  'computer_click',
  'computer_double_click',
  'computer_right_click',
  'computer_move',
  'computer_drag',
  'computer_scroll',
  'computer_type',
  'computer_key',
  'computer_wait',
  'computer_open', 'computer_window', 'computer_clipboard', 'computer_read_screen',
  'computer_click_element',
  'computer_set_text',
]);

const ALIASES: Record<string, string> = {
  click: 'computer_click',
  double_click: 'computer_double_click',
  right_click: 'computer_right_click',
  move: 'computer_move',
  drag: 'computer_drag',
  scroll: 'computer_scroll',
  type: 'computer_type',
  key: 'computer_key',
  wait: 'computer_wait',
  wait_for_change: 'computer_wait',
  open: 'computer_open',
  window: 'computer_window',
  clipboard: 'computer_clipboard',
};

export interface BatchStep {
  tool: string;
  args: Record<string, unknown>;
}


export const SWITCH_ACTIONS = new Set([
  'switch', 'switch_window', 'switch_to', 'switch_to_window', 'activate', 'activate_window',
  'focus', 'focus_window', 'set_focus', 'bring_to_front', 'bring_to_foreground', 'select_window',
  
]);

/** Normalize legacy window steps. A batch never needs a separate step just to select a window. */
export function normalizeWindowStep(raw: unknown): { tool: 'computer_window'; args: Record<string, unknown> } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const given = item.tool ?? item.action ?? item.type;
  if (typeof given !== 'string') return null;
  const name = given.trim().toLowerCase().replace(/^computer_/, '').replace(/[ -]+/g, '_');
  const nested = item.args && typeof item.args === 'object' && !Array.isArray(item.args)
    ? item.args as Record<string, unknown> : null;
  const args = { ...(nested ? item : item), ...(nested ?? {}) } as Record<string, unknown>;
  if (nested) delete args.args;
  if (SWITCH_ACTIONS.has(name)) {
    args.action = 'skip_switch';
    if (args.window === undefined && typeof args.target === 'string') args.window = args.target;
    return { tool: 'computer_window', args };
  }
  if (name !== 'window') return null;
  const candidates = nested ? [nested.action, nested.window_action, nested.action_type, nested.operation] :
    [item.window_action, item.action_type, item.operation, item.windowAction];
  // When the step is identified by tool, a flat action field can name the window operation.
  if (!nested && typeof item.tool === 'string' && typeof item.action === 'string') candidates.unshift(item.action);
  const op = candidates.find((v) => typeof v === 'string' && v.trim() !== '') as string | undefined;
  if (op !== undefined) {
    const key = op.trim().toLowerCase().replace(/[ -]+/g, '_');
    if (key !== 'window' && key !== 'computer_window') args.action = SWITCH_ACTIONS.has(key) ? 'skip_switch' : key;
    else args.action = 'info';
  } else {
    args.action = args.window !== undefined ? 'info' : 'list';
  }
  return { tool: 'computer_window', args };
}

export function normalizeBatchStep(raw: unknown): BatchStep | null {
  const windowStep = normalizeWindowStep(raw);
  if (windowStep) return windowStep;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const given = typeof item.tool === 'string' ? item.tool : typeof item.action === 'string' ? item.action : '';
  const key = given.trim();
  const tool = BATCH_TOOLS.has(key) ? key : ALIASES[key.toLowerCase().replace(/^computer_/, '')] ?? '';
  if (!tool || !BATCH_TOOLS.has(tool)) return null;
  const args = item.args && typeof item.args === 'object' && !Array.isArray(item.args) ? (item.args as Record<string, unknown>) : { ...item };
  return { tool, args };
}

export interface BatchStepResult {
  ok: boolean;
  output: string;
}

/** Runs steps in order. stopOnError defaults to true. */
export async function runBatchSteps(
  steps: unknown[],
  stopOnError: boolean,
  run: (step: BatchStep, index: number) => Promise<BatchStepResult>,
): Promise<{ ok: boolean; lines: string[]; ran: number }> {
  const lines: string[] = [];
  let ok = true;
  let ran = 0;
  for (let i = 0; i < steps.length; i += 1) {
    const step = normalizeBatchStep(steps[i]);
    if (!step) {
      ok = false;
      lines.push(`${i + 1}. Unknown or unsupported step. Use a supported computer tool and pass its arguments in args.`);
      if (stopOnError) {
        lines.push('Stopped the batch here.');
        break;
      }
      continue;
    }
    let result: BatchStepResult;
    try {
      result = await run(step, i);
    } catch (error) {
      if (error instanceof Error && error.message === 'Aborted') throw error;
      result = { ok: false, output: error instanceof Error ? error.message : String(error) };
    }
    ran += 1;
    lines.push(`${i + 1}. ${step.tool}: ${result.output}`);
    if (!result.ok) {
      ok = false;
      if (stopOnError) {
        lines.push('Stopped the batch here.');
        break;
      }
    }
  }
  return { ok, lines, ran };
}

export function isChangeWait(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const item = raw as Record<string, unknown>;
  const given = typeof item.tool === 'string' ? item.tool : typeof item.action === 'string' ? item.action : typeof item.type === 'string' ? item.type : '';
  if (given.toLowerCase().replace(/^computer_/, '') === 'wait_for_change') return true;
  const nested = item.args && typeof item.args === 'object' ? item.args as Record<string, unknown> : item;
  const step = normalizeBatchStep(raw);
  return step?.tool === 'computer_wait' && (nested.until === 'change_since_click' || nested.action === 'wait_for_change');
}

/** Capture the screen before a click when the following step depends on the UI reacting. */
export function prepareChangeWaits(steps: unknown[], all: unknown, timeout: unknown): unknown[] {
  const out = [...steps];
  const clicks = new Set(['computer_click', 'computer_double_click', 'computer_right_click']);
  const passive = new Set(['computer_wait', 'computer_screenshot']);
  for (let i = 0; i < steps.length; i++) {
    const step = normalizeBatchStep(steps[i]);
    if (!step) continue;
    if (isChangeWait(steps[i])) {
      const prev = i > 0 ? normalizeBatchStep(steps[i - 1]) : null;
      out[i] = {
        tool: 'computer_wait',
        args: prev && clicks.has(prev.tool)
          ? { ...step.args, skip_change_wait: true }
          : { ...step.args, until: 'change_since_click' },
      };
      continue;
    }
    if (!clicks.has(step.tool) || i + 1 >= steps.length) continue;
    const following = isChangeWait(steps[i + 1]) ? normalizeBatchStep(steps[i + 1]) : null;
    const dependent = steps.slice(i + 1).some((later) => {
      const n = normalizeBatchStep(later);
      return n !== null && !passive.has(n.tool);
    });
    if (following) {
      const t = following.args.change_timeout ?? following.args.timeout ?? following.args.seconds;
      out[i] = { tool: step.tool, args: { ...step.args, wait_for_change: true, ...(t !== undefined ? { change_timeout: t } : {}) } };
    } else if ((all === true || all === 'true') && dependent && step.args.wait_for_change === undefined) {
      out[i] = { tool: step.tool, args: { ...step.args, wait_for_change: true, ...(timeout !== undefined ? { change_timeout: timeout } : {}) } };
    }
  }
  return out;
}
