import { useEffect, useMemo, useRef, useState } from 'react';
import { Gauge } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { buildSystemPrompt, chatToolDefinitions } from '../../../electron/agentPrompt';
import { contentTokens, estimateTokens, planTrim, reservedFor, toolCallTokens } from '../../../electron/contextMath';
import { useComputer } from '@/store/computerUseStore';
import { toApiMessages } from '@/lib/runChat';
import type { ChatSession } from '@/store/chatStore';
import { useSettings } from '@/store/settingsStore';

function fmt(n: number, locale = 'en-US'): string {
  return Math.round(n).toLocaleString(locale);
}

function compact(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

export default function ContextMeter({ session }: { session: ChatSession }) {
  const { t, i18n } = useTranslation();
  const numLocale = 'en-US';
  const contextSize = useSettings((state) => state.contextSize);
  const computerOn = useComputer((state) => state.active);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const stats = useMemo(() => {
    const workMode = Boolean(session.workMode && session.workingDirectory);
    const system = buildSystemPrompt(workMode ? session.workingDirectory ?? null : null, 'win32', { computer: computerOn });
    const systemTokens = estimateTokens(system) + 4;
    const toolDefs = chatToolDefinitions(workMode, computerOn);
    const toolDefTokens = toolDefs.length ? estimateTokens(JSON.stringify(toolDefs)) : 0;
    const api = toApiMessages(session.messages);
    let user = 0;
    let assistant = 0;
    let tools = 0;
    for (const m of api) {
      if (m.role === 'user') user += 4 + contentTokens(m.content);
      else if (m.role === 'assistant') {
        assistant += 4 + contentTokens(m.content);
        tools += toolCallTokens(m);
      } else if (m.role === 'tool') tools += 4 + contentTokens(m.content);
    }
    const screenImages = session.messages.reduce((sum, m) => sum + (m.toolCalls ?? []).filter((call) => call.image).length, 0);
    const keptImages = Math.min(3, screenImages);
    const reasoning = session.messages.reduce((sum, m) => sum + estimateTokens(m.reasoning), 0);
    const plan = planTrim([{ role: 'system', content: system }, ...api], contextSize, toolDefTokens);
    const estimated = plan.untrimmedTotal;
    const lastUsage = [...session.messages].reverse().find((m) => m.role === 'assistant' && m.usage)?.usage;
    const real = lastUsage ? lastUsage.promptTokens + lastUsage.completionTokens : null;
    const used = real ?? estimated;
    return {
      workMode,
      systemTokens,
      toolDefTokens,
      user,
      assistant,
      tools,
      reasoning,
      screenImages,
      keptImages,
      estimated,
      lastUsage,
      real,
      used,
      dropped: plan.dropped,
      reserved: reservedFor(contextSize),
      messageCount: session.messages.filter((m) => !m.isError).length,
      percent: Math.min(100, (used / contextSize) * 100),
    };
  }, [session, contextSize, computerOn]);

  const ringColor = stats.percent >= 90 ? '#f87171' : stats.percent >= 70 ? '#fcd34d' : '#8b7cf6';
  const tone = stats.percent >= 90 ? 'bg-red-400' : stats.percent >= 70 ? 'bg-amber-300' : 'bg-gradient-to-r from-accent-purple to-accent-blue';
  const rows: { label: string; value: number; note?: string }[] = [
    { label: t('context.systemPrompt'), value: stats.systemTokens },
    ...(stats.toolDefTokens > 0 ? [{ label: t('context.toolDefinitions'), value: stats.toolDefTokens }] : []),
    { label: t('context.userMessages'), value: stats.user },
    { label: t('context.assistantMessages'), value: stats.assistant },
    { label: t('context.toolCalls'), value: stats.tools },
    { label: t('context.reasoning'), value: stats.reasoning, note: t('context.notSentBack') },
    ...(stats.screenImages > 0 ? [{ label: t('context.screenImages', { kept: stats.keptImages, total: stats.screenImages }), value: stats.keptImages * 1500 }] : []),
  ];

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-label={t('context.usage')}
        title={`${t('context.usage')}: ${stats.percent < 1 && stats.used > 0 ? '<1' : Math.round(stats.percent)}%`}
        className={`relative flex h-7 w-7 items-center justify-center rounded-full transition hover:bg-white/[0.06] ${
          open ? 'bg-white/[0.08]' : ''
        }`}
      >
        <svg viewBox="0 0 24 24" className="h-[18px] w-[18px] -rotate-90" aria-hidden>
          <circle cx="12" cy="12" r="9" fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="2.5" />
          <circle
            cx="12"
            cy="12"
            r="9"
            fill="none"
            stroke={ringColor}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={`${(Math.min(100, Math.max(stats.percent, stats.used > 0 ? 2 : 0)) / 100) * 56.55} 56.55`}
          />
        </svg>
      </button>
      {open ? (
        <div className="absolute bottom-full end-0 z-50 mb-2 w-80 rounded-2xl border border-white/10 bg-[#14141f]/[0.98] p-4 text-xs text-text-primary shadow-2xl shadow-black/60 backdrop-blur-xl">
          <div className="mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              <Gauge size={14} strokeWidth={1.8} aria-hidden className="text-accent-purple" />
              {t('context.title')}
            </span>
            <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] text-text-muted">
              {stats.real !== null ? t('context.apiReported') : t('context.estimated')}
            </span>
          </div>
          <p className="mb-2 tabular-nums text-text-muted">
            {t('context.summary', { used: fmt(stats.used, numLocale), total: fmt(contextSize, numLocale), percent: stats.percent.toLocaleString(numLocale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
          </p>
          <div className="mb-3 h-2 overflow-hidden rounded-full bg-white/10">
            <div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.max(stats.percent, stats.used > 0 ? 1 : 0)}%` }} />
          </div>

          <p className="mb-1 text-[10px] uppercase tracking-wider text-text-muted/70">{t('context.breakdown')}</p>
          <ul className="mb-3 flex flex-col gap-1">
            {rows.map((row) => (
              <li key={row.label} className="flex items-center justify-between gap-2">
                <span className="text-text-muted">
                  {row.label}
                  {row.note ? <span className="text-text-muted/60"> ({row.note})</span> : null}
                </span>
                <span className="tabular-nums">{compact(row.value)}</span>
              </li>
            ))}
            <li className="mt-1 flex items-center justify-between gap-2 border-t border-white/10 pt-1">
              <span className="text-text-muted">{t('context.estimatedTotal')}</span>
              <span className="tabular-nums font-medium">{fmt(stats.estimated)}</span>
            </li>
          </ul>

          {stats.lastUsage ? (
            <div className="mb-3 rounded-xl border border-white/10 bg-white/[0.03] p-2">
              <p className="mb-1 text-[10px] uppercase tracking-wider text-text-muted/70">{t('context.lastRequest')}</p>
              <div className="flex justify-between tabular-nums">
                <span className="text-text-muted">{t('context.prompt')}</span>
                <span>{fmt(stats.lastUsage.promptTokens)}</span>
              </div>
              <div className="flex justify-between tabular-nums">
                <span className="text-text-muted">{t('context.completion')}</span>
                <span>{fmt(stats.lastUsage.completionTokens)}</span>
              </div>
              <div className="flex justify-between tabular-nums">
                <span className="text-text-muted">{t('context.total')}</span>
                <span>{fmt(stats.lastUsage.totalTokens)}</span>
              </div>
            </div>
          ) : (
            <p className="mb-3 text-text-muted/80">{t('context.noUsage')}</p>
          )}

          <div className="flex flex-col gap-1 tabular-nums">
            <div className="flex justify-between">
              <span className="text-text-muted">{t('context.messages')}</span>
              <span>{stats.messageCount}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-text-muted">{t('context.reserved')}</span>
              <span>{fmt(stats.reserved)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-text-muted">{t('context.trimmed')}</span>
              <span className={stats.dropped ? 'text-amber-200' : ''}>{stats.dropped}</span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
