import type { ToolOutput } from './shared';
import {
  browserClick,
  browserHistoryNav,
  browserNavigate,
  browserRead,
  browserScroll,
  browserType,
  captureBrowserPage,
  openAgentBrowser,
  type BrowserPageData,
} from './agentBrowser';
import { searchBrowserHistory } from './chromeHistory';

function formatElements(page: BrowserPageData, limit = 80): string {
  const list = page.elements.slice(0, limit);
  if (!list.length) return '(no interactive elements found)';
  const lines = list.map((el) => {
    const kind = el.tag === 'input' ? 'input[' + (el.type || 'text') + ']' : el.tag === 'a' ? 'link' : el.tag;
    const label = el.label ? ' "' + el.label + '"' : '';
    const val = el.value ? ' = "' + el.value + '"' : '';
    const href = el.href && el.tag === 'a' ? ' -> ' + el.href : '';
    return '[' + el.ref + '] ' + kind + label + val + href;
  });
  if (page.truncatedElements || page.elements.length > limit) {
    lines.push('... (more elements not shown)');
  }
  return lines.join('\n');
}

function formatCompactSummary(page: BrowserPageData): string {
  const head = 'Title: ' + (page.title || '(untitled)') + '\nURL: ' + page.url;
  const excerpt = page.text
    ? page.text.slice(0, 1200) + (page.text.length > 1200 ? '\n... (call browser_read for full text)' : '')
    : '(no visible text)';
  return head + '\n\nInteractive elements (use ref with browser_click / browser_type):\n' + formatElements(page, 40) + '\n\nPage excerpt:\n' + excerpt;
}

function formatFullRead(page: BrowserPageData): string {
  const head = 'Title: ' + (page.title || '(untitled)') + '\nURL: ' + page.url;
  return head + '\n\nInteractive elements (use ref with browser_click / browser_type):\n' + formatElements(page, 80) + '\n\nVisible text:\n' + (page.text || '(empty)');
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

export async function executeBrowserTool(
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  context: { noVision: boolean },
): Promise<ToolOutput> {
  try {
    switch (name) {
      case 'browser_navigate': {
        const url = str(args.url);
        if (!url) return { ok: false, output: 'url is required.' };
        const page = await browserNavigate(url, signal);
        return { ok: true, output: formatCompactSummary(page) };
      }
      case 'browser_read': {
        const page = await browserRead();
        return { ok: true, output: formatFullRead(page) };
      }
      case 'browser_click': {
        const ref = str(args.ref) || undefined;
        const selector = str(args.selector) || undefined;
        const { clicked, page } = await browserClick(ref, selector, signal);
        return { ok: true, output: 'Clicked "' + clicked + '".\n' + formatCompactSummary(page) };
      }
      case 'browser_type': {
        const ref = str(args.ref) || undefined;
        const selector = str(args.selector) || undefined;
        if (typeof args.text !== 'string') return { ok: false, output: 'text is required.' };
        const clear = args.clear !== false;
        const submit = args.submit === true;
        const { typed, page } = await browserType(ref, selector, args.text, clear, submit, signal);
        return { ok: true, output: 'Typed into "' + typed + '"' + (submit ? ' and submitted' : '') + '.\n' + formatCompactSummary(page) };
      }
      case 'browser_scroll': {
        const rawDir = str(args.direction).toLowerCase();
        const dir: 'down' | 'up' | 'top' | 'bottom' =
          rawDir === 'up' || rawDir === 'top' || rawDir === 'bottom' ? rawDir : 'down';
        const pos = await browserScroll(dir, num(args.amount));
        return { ok: true, output: 'Scrolled ' + dir + ' (y=' + pos.y + ' / ' + pos.maxY + ').' };
      }
      case 'browser_back': {
        const rawAct = str(args.action).toLowerCase();
        const action: 'back' | 'forward' | 'reload' =
          rawAct === 'forward' || rawAct === 'reload' ? rawAct : 'back';
        const page = await browserHistoryNav(action, signal);
        return { ok: true, output: 'Action: ' + action + '.\n' + formatCompactSummary(page) };
      }
      case 'browser_history': {
        const result = searchBrowserHistory({
          query: str(args.query) || undefined,
          domain: str(args.domain) || undefined,
          limit: num(args.limit),
        });
        const lines = result.entries.map((entry, idx) => {
          const title = entry.title ? '"' + entry.title.slice(0, 80) + '" ' : '';
          return idx + 1 + '. [' + entry.source + '] ' + title + entry.url + ' (' + entry.visitedAt.slice(0, 16).replace('T', ' ') + ' UTC)';
        });
        const parts: string[] = [];
        if (result.note) parts.push(result.note);
        if (lines.length) parts.push(lines.join('\n'));
        else parts.push('No matching history entries found.');
        return { ok: true, output: parts.join('\n') };
      }
      case 'browser_screenshot': {
        const shot = await captureBrowserPage();
        const base = 'Captured the browser page (' + shot.width + 'x' + shot.height + ' pixels).';
        if (context.noVision) {
          return {
            ok: true,
            output: base + ' NOTE: the selected model/API does not accept images, so use browser_read to inspect the page as text.',
            thumb: shot.thumb,
          };
        }
        return {
          ok: true,
          output: base + ' The image follows in the next message.',
          thumb: shot.thumb,
          modelImage: { url: shot.dataUrl, width: shot.width, height: shot.height },
        };
      }
      case 'browser_show': {
        const state = openAgentBrowser();
        return {
          ok: true,
          output: 'Opened the Agent Browser panel' + (state.url && state.url !== 'about:blank' ? ' at ' + state.url : '') + '.',
        };
      }
      default:
        return { ok: false, output: 'Unknown browser tool: ' + name };
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'Aborted') throw error;
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}
