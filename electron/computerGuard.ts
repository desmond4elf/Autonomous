/** Whether a tool call actually performed desktop input, rather than only observing the screen. */
export function isDesktopAction(name: string, raw: string): boolean {
  let action = '';
  let args: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw || '{}');
    if (parsed && typeof parsed === 'object') {
      args = parsed as Record<string, unknown>;
      action = String(args.action ?? '');
    }
  } catch {
    return false;
  }
  if (name === 'computer') {
    if (action === 'batch') {
      let list = args.actions;
      if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch { return false; }
      }
      return Array.isArray(list) && list.some((step) =>
        step && typeof step === 'object' && isDesktopAction('computer', JSON.stringify(step)));
    }
    return ['click', 'double_click', 'right_click', 'drag', 'type', 'key', 'scroll'].includes(action);
  }
  if (name === 'window') return action === 'open';
  return ['computer_click', 'computer_double_click', 'computer_right_click', 'computer_drag',
    'computer_type', 'computer_key', 'computer_scroll', 'computer_open'].includes(name);
}
