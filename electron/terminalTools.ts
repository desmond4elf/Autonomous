import type { ToolOutput } from './shared';
import { requestTerminalPanel } from './agentTerminalPanel';
import { terminalRecentText, terminalRun, terminalSend, terminalState } from './agentTerminal';

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function int(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : undefined;
}

function stateLine(): string {
  const s = terminalState();
  return 'Terminal: ' + (s.running ? 'running' : 'not running') + ' | shell: ' + s.shell + ' | cwd: ' + s.cwd;
}

/** defaultCwd: workspace folder in Work mode, otherwise the home folder. */
export async function executeTerminalTool(
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  defaultCwd: string | null,
): Promise<ToolOutput> {
  try {
    switch (name) {
      case 'terminal_run': {
        const command = str(args.command);
        if (!command || !command.trim()) return { ok: false, output: 'command is required' };
        const result = await terminalRun(command, {
          timeoutMs: int(args.timeout_ms),
          cwd: str(args.cwd) ?? null,
          defaultCwd,
          signal,
        });
        const status = result.done
          ? 'finished' + (result.exitCode !== null ? ' (exit code ' + result.exitCode + ')' : '')
          : result.shellExited
            ? 'the shell exited'
            : 'still running (timed out waiting); use terminal_read to see more output, or terminal_send to send input';
        return {
          ok: result.done ? result.exitCode === null || result.exitCode === 0 : !result.shellExited,
          output: status + '\n' + stateLine() + '\n\n' + (result.output || '(no output)'),
        };
      }
      case 'terminal_read': {
        const text = terminalRecentText(int(args.max_chars) ?? 20000);
        return { ok: true, output: stateLine() + '\n\n' + (text.trim() || '(terminal is empty)') };
      }
      case 'terminal_send': {
        const input = str(args.input) ?? str(args.text);
        if (input === undefined) return { ok: false, output: 'input is required' };
        terminalSend(input, defaultCwd);
        return { ok: true, output: 'Sent input to the terminal. Use terminal_read to see the response.\n' + stateLine() };
      }
      case 'terminal_show': {
        requestTerminalPanel();
        return { ok: true, output: 'Opened the Terminal tab in the right panel.' };
      }
      default:
        return { ok: false, output: 'Unknown terminal tool: ' + name };
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'Aborted') throw error;
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}
