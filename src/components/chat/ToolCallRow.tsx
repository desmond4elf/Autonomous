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
  Search,
  Type,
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
  computer_window: AppWindow,
  computer_clipboard: FileText,
  computer_actions: ListChecks,
  computer_mouse_path: Move,
  computer_cursor_position: MousePointer2,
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
  'computer',
  'window',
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

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function stepKey(name: string): string {
  if (name === 'list_dir' || name === 'search_files') return 'tools.stepFiles';
  if (name === 'read_file') return 'tools.stepRead';
  if (name === 'write_file' || name === 'edit_file') return 'tools.stepWrite';
  if (name === 'run_command') return 'tools.stepCommand';
  if (name === 'computer_batch' || name === 'computer_actions') return 'tools.stepBatch';
  if (name === 'computer_open') return 'tools.stepOpen';
  if (name === 'computer_wait') return 'tools.stepWait';
  if (name.startsWith('computer_')) return name === 'computer_screenshot' || name === 'computer_read_screen' || name === 'computer_cursor_position' ? 'tools.stepScreen' : 'tools.stepAct';
  return 'tools.stepTool';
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
  const action = typeof args.action === 'string' ? args.action : '';
  const displayName = call.name === 'computer' ? 'computer_' + action
    : call.name === 'window' ? (action === 'open' ? 'computer_open' : 'computer_window')
    : call.name === 'read_ui' ? 'computer_read_screen'
    : call.name;
  const Icon = isMcp ? Server : (TOOL_ICONS[displayName] ?? (call.name === 'read_ui' ? Camera : Wrench));
  const mcpParts = isMcp ? call.name.slice(5).split('__') : [];
  const label = isMcp
    ? t('tools.mcpCall', { server: mcpParts[0] ?? '', tool: mcpParts.slice(1).join('__') || call.name })
    : displayName === 'computer_read_screen'
      ? t('tools.computer_screenshot')
    : displayName in TOOL_ICONS
      ? t(`tools.${displayName}`)
      : call.name;
  const detail = t(call.status === 'error' ? 'tools.stepFailed' : stepKey(displayName));
  const fullOnly = call.name === 'run_command' || COMPUTER_TOOLS.has(call.name) || isMcp;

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
        onClick={() => pending && setOpen((current) => !current)}
        aria-expanded={pending ? open : undefined}
        className="flex w-full min-w-0 items-center gap-1.5 px-2.5 py-1.5 text-start text-text-muted transition hover:text-text-primary"
      >
        {pending ? <ChevronRight size={12} strokeWidth={1.8} aria-hidden className={`shrink-0 transition-transform ${open ? 'rotate-90' : 'rtl:rotate-180'}`} /> : null}
        <Icon size={13} strokeWidth={1.8} aria-hidden className="shrink-0 text-accent-purple" />
        <span dir="auto" className="min-w-0 flex-1 truncate font-medium text-text-primary">{detail}</span>
        <StatusIcon status={call.status} />
      </button>
      {pending && open ? (
        <div className="flex flex-col gap-2 border-t border-white/10 px-2.5 py-2">
          {call.name === 'run_command' && typeof args.command === 'string' ? (
            <pre dir="ltr" className="tool-pre max-h-40">
              {args.command}
            </pre>
          ) : null}
          {pending ? (
            canApprove ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300/25 bg-black/20 px-2.5 py-2">
                <span className="me-auto text-amber-100">
                  {COMPUTER_TOOLS.has(call.name)
                    ? t('tools.allowComputer')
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
