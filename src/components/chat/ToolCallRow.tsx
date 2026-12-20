import { useEffect, useState, type ComponentType } from 'react';
import {
  Ban,
  Camera,
  Check,
  ChevronRight,
  CircleCheck,
  CircleX,
  Clock,
  FilePen,
  FilePlus,
  FileText,
  ExternalLink,
  FolderTree,
  Globe,
  History,
  Hourglass,
  Keyboard,
  LoaderCircle,
  AppWindow,
  ArrowDownUp,
  ListChecks,
  MousePointer2,
  MousePointerClick,
  Move,
  Pointer,
  Play,
  Power,
  PowerOff,
  Search,
  Type,
  Workflow,
  ShieldCheck,
  SquareTerminal,
  Server,
  Wrench,
  X,
  type LucideProps,
} from 'lucide-react';
import { answerApproval } from '@/lib/runChat';
import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '@/store/chatStore';

const TOOL_ICONS: Record<string, ComponentType<LucideProps>> = {
  list_dir: FolderTree,
  read_file: FileText,
  search_files: Search,
  write_file: FilePlus,
  edit_file: FilePen,
  run_command: SquareTerminal,
  computer_screenshot: Camera,
  computer_move: MousePointer2,
  computer_click: MousePointerClick,
  computer_double_click: MousePointerClick,
  computer_right_click: Pointer,
  computer_drag: Move,
  computer_scroll: ArrowDownUp,
  computer_type: Type,
  computer_key: Keyboard,
  computer_open: AppWindow,
  computer_wait: Hourglass,
  computer_actions: ListChecks,
  computer_mouse_path: Move,
  computer_cursor_position: MousePointer2,
  list_workflows: Workflow,
  get_workflow: Workflow,
  update_workflow: FilePen,
  activate_workflow: Power,
  deactivate_workflow: PowerOff,
  list_executions: ListChecks,
  get_execution: Play,
  browser_navigate: Globe,
  browser_read: FileText,
  browser_click: MousePointerClick,
  browser_type: Type,
  browser_scroll: ArrowDownUp,
  browser_back: AppWindow,
  browser_history: History,
  browser_screenshot: Camera,
  browser_show: ExternalLink,
  terminal_run: SquareTerminal,
  terminal_read: SquareTerminal,
  terminal_send: SquareTerminal,
  terminal_show: SquareTerminal,
};

const COMPUTER_TOOLS = new Set([
  'computer_click',
  'computer_double_click',
  'computer_right_click',
  'computer_drag',
  'computer_scroll',
  'computer_type',
  'computer_key',
  'computer_open',
  'computer_actions',
]);
const N8N_WRITES = new Set(['update_workflow', 'activate_workflow', 'deactivate_workflow']);
const BROWSER_MUTATING = new Set(['browser_navigate', 'browser_click', 'browser_type', 'browser_back', 'browser_scroll']);
const TERMINAL_MUTATING = new Set(['terminal_run', 'terminal_send']);

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function summary(name: string, args: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  const n = (v: unknown) => (typeof v === 'number' || typeof v === 'string' ? String(Math.round(Number(v))) : '?');
  switch (name) {
    case 'run_command':
    case 'terminal_run':
      return s(args.command);
    case 'terminal_send':
      return s(args.input) || s(args.text);
    case 'computer_move':
    case 'computer_double_click':
    case 'computer_right_click':
      return `(${n(args.x)}, ${n(args.y)})`;
    case 'computer_click':
      return `(${n(args.x)}, ${n(args.y)})${s(args.button) && s(args.button) !== 'left' ? ` ${s(args.button)}` : ''}`;
    case 'computer_drag':
      return `(${n(args.x1)}, ${n(args.y1)}) → (${n(args.x2)}, ${n(args.y2)})`;
    case 'computer_scroll':
      return `(${n(args.x)}, ${n(args.y)}) ${n(args.dy ?? 3)}`;
    case 'computer_type':
      return s(args.text).replace(/\s+/g, ' ').slice(0, 80);
    case 'computer_key':
      return s(args.keys);
    case 'computer_open':
      return s(args.target);
    case 'computer_wait':
      return `${String(args.seconds ?? 1)}s`;
    case 'computer_actions':
      return Array.isArray(args.actions) ? `${args.actions.length}×` : '';
    case 'computer_mouse_path':
      return s(args.shape) || (Array.isArray(args.points) ? `${args.points.length} pts` : '');
    case 'get_workflow':
    case 'activate_workflow':
    case 'deactivate_workflow':
    case 'get_execution':
      return s(args.id);
    case 'update_workflow':
      return s(args.name) || s(args.id);
    case 'list_workflows':
      return s(args.search);
    case 'list_executions':
      return s(args.workflow_id);
    case 'search_files':
      return `"${s(args.query)}"${s(args.path) && s(args.path) !== '.' ? ` in ${s(args.path)}` : ''}`;
    case 'browser_navigate':
      return s(args.url);
    case 'browser_click':
      return s(args.ref) || s(args.selector);
    case 'browser_type':
      return s(args.text).replace(/\s+/g, ' ').slice(0, 80);
    case 'browser_scroll':
      return s(args.direction) || 'down';
    case 'browser_back':
      return s(args.action) || 'back';
    case 'browser_history':
      return s(args.query) || s(args.domain);
    case 'list_dir':
      return s(args.path) || '.';
    default:
      return s(args.path);
  }
}

function prettyArgs(name: string, args: Record<string, unknown>, raw: string): string {
  if (!Object.keys(args).length) return raw;
  const copy: Record<string, unknown> = { ...args };
  // Long file bodies are shown separately below.
  if (name === 'write_file' && typeof copy.content === 'string') delete copy.content;
  return JSON.stringify(copy, null, 2);
}

function StatusIcon({ status }: { status: ToolCallRecord['status'] }) {
  const { t } = useTranslation();
  switch (status) {
    case 'running':
      return <LoaderCircle size={13} strokeWidth={2} aria-label={t('tools.running')} className="shrink-0 animate-spin text-accent-blue" />;
    case 'done':
      return <CircleCheck size={13} strokeWidth={2} aria-label={t('tools.done')} className="shrink-0 text-emerald-300" />;
    case 'error':
      return <CircleX size={13} strokeWidth={2} aria-label={t('tools.failed')} className="shrink-0 text-red-300" />;
    case 'rejected':
      return <Ban size={13} strokeWidth={2} aria-label={t('tools.rejected')} className="shrink-0 text-text-muted" />;
    default:
      return <Clock size={13} strokeWidth={2} aria-label={t('tools.waitingApproval')} className="shrink-0 text-amber-200" />;
  }
}

export default function ToolCallRow({ call, canApprove }: { call: ToolCallRecord; canApprove: boolean }) {
  const { t } = useTranslation();
  const pending = call.status === 'pending_approval';
  const [open, setOpen] = useState(pending);
  const [answered, setAnswered] = useState(false);
  const args = parseArgs(call.arguments);
  const isMcp = call.name.startsWith('mcp__');
  const Icon = isMcp ? Server : (TOOL_ICONS[call.name] ?? Wrench);
  const mcpParts = isMcp ? call.name.slice(5).split('__') : [];
  const label = isMcp
    ? t('tools.mcpCall', { server: mcpParts[0] ?? '', tool: mcpParts.slice(1).join('__') || call.name })
    : call.name in TOOL_ICONS
      ? t(`tools.${call.name}`)
      : call.name;
  const detail = summary(call.name, args);
  const fullOnly = call.name === 'run_command' || COMPUTER_TOOLS.has(call.name) || BROWSER_MUTATING.has(call.name) || TERMINAL_MUTATING.has(call.name) || isMcp || N8N_WRITES.has(call.name);

  useEffect(() => {
    if (pending) setOpen(true);
    else setAnswered(false);
  }, [pending]);

  const decide = (decision: 'approve' | 'reject' | 'always') => {
    setAnswered(true);
    answerApproval(call.id, decision);
  };

  return (
    <div
      className={`rounded-xl border text-xs ${
        pending ? 'border-amber-300/40 bg-amber-300/[0.06]' : 'border-white/10 bg-black/20'
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-1.5 px-2.5 py-1.5 text-start text-text-muted transition hover:text-text-primary"
      >
        <ChevronRight size={12} strokeWidth={1.8} aria-hidden className={`shrink-0 transition-transform ${open ? 'rotate-90' : 'rtl:rotate-180'}`} />
        <Icon size={13} strokeWidth={1.8} aria-hidden className="shrink-0 text-accent-purple" />
        <span className="shrink-0 font-medium text-text-primary">{label}</span>
        {detail ? (
          <span dir="ltr" className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-muted">
            {detail}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {call.image ? <img src={call.image} alt="" className="h-5 w-8 shrink-0 rounded-[3px] border border-white/10 object-cover" /> : null}
        <StatusIcon status={call.status} />
      </button>
      {open ? (
        <div className="flex flex-col gap-2 border-t border-white/10 px-2.5 py-2">
          <pre dir="ltr" className="tool-pre">
            {prettyArgs(call.name, args, call.arguments)}
          </pre>
          {call.name === 'write_file' && typeof args.content === 'string' ? (
            <pre dir="ltr" className="tool-pre max-h-48">
              {args.content}
            </pre>
          ) : null}
          {call.name === 'edit_file' && typeof args.old_string === 'string' ? (
            <div className="grid gap-1">
              <pre dir="ltr" className="tool-pre max-h-40 border-red-400/20 text-red-200/90">
                {args.old_string}
              </pre>
              <pre dir="ltr" className="tool-pre max-h-40 border-emerald-400/20 text-emerald-200/90">
                {typeof args.new_string === 'string' ? args.new_string : ''}
              </pre>
            </div>
          ) : null}
          {call.image ? <img src={call.image} alt={t('tools.screenshotAlt')} className="max-h-56 w-full rounded-lg border border-white/10 object-contain" /> : null}
          {call.result !== undefined && call.result !== '' ? (
            <pre dir="ltr" className={`tool-pre max-h-64 ${call.status === 'error' ? 'text-red-200/90' : ''}`}>
              {call.result}
            </pre>
          ) : null}
          {pending ? (
            canApprove ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300/25 bg-black/20 px-2.5 py-2">
                <span className="me-auto text-amber-100">
                  {COMPUTER_TOOLS.has(call.name)
                    ? t('tools.allowComputer')
                    : BROWSER_MUTATING.has(call.name)
                      ? t('tools.allowBrowser', { tool: label })
                      : N8N_WRITES.has(call.name)
                        ? t('tools.allowN8n', { tool: label })
                        : isMcp
                          ? t('tools.allowMcp', { tool: label })
                        : t('tools.allow', { tool: label })}
                </span>
                <button
                  type="button"
                  disabled={answered}
                  onClick={() => decide('approve')}
                  className="flex items-center gap-1 rounded-lg bg-gradient-to-r from-accent-purple to-accent-blue px-2.5 py-1 font-semibold text-white transition enabled:hover:brightness-110 disabled:opacity-50"
                >
                  <Check size={12} strokeWidth={2.2} aria-hidden />
                  {t('tools.approve')}
                </button>
                <button
                  type="button"
                  disabled={answered}
                  onClick={() => decide('reject')}
                  className="flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-text-primary transition enabled:hover:bg-white/10 disabled:opacity-50"
                >
                  <X size={12} strokeWidth={2.2} aria-hidden />
                  {t('tools.reject')}
                </button>
                <button
                  type="button"
                  disabled={answered}
                  onClick={() => decide('always')}
                  title={fullOnly ? t('tools.alwaysFullHint') : t('tools.alwaysEditsHint')}
                  className="flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1 text-text-muted transition enabled:hover:bg-white/10 enabled:hover:text-text-primary disabled:opacity-50"
                >
                  <ShieldCheck size={12} strokeWidth={2} aria-hidden />
                  {fullOnly ? t('tools.alwaysFull') : t('tools.alwaysEdits')}
                </button>
              </div>
            ) : (
              <p className="text-text-muted">{t('tools.waitingApprovalText')}</p>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
