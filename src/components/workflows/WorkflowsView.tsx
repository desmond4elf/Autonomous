import { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, CircleCheck, CircleX, LoaderCircle, Pencil, RefreshCw, Search, Settings, Trash, Workflow } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useN8n } from '@/store/n8nStore';
import { useSettings } from '@/store/settingsStore';

interface WorkflowSummary {
  id: string;
  name: string;
  active: boolean;
  updatedAt?: string;
  tags: string[];
  nodeCount: number;
}

interface ExecutionSummary {
  id: string;
  status: string;
  mode?: string;
  startedAt?: string;
}

interface RawNode {
  name: string;
  type: string;
  [key: string]: unknown;
}

type Connections = Record<string, Record<string, { node: string }[][]>>;

interface WorkflowDetail {
  id: string;
  name: string;
  active: boolean;
  nodes: RawNode[];
  connections: Connections;
}

async function call<T>(op: string, args?: unknown): Promise<{ data: T; notes: string[] }> {
  const api = window.electronAPI?.n8n;
  if (!api) throw new Error('n8n is not available in this window. Restart the app.');
  const result = await api.call(op, args);
  if (!result.ok) throw new Error(result.error);
  return { data: result.data as T, notes: result.notes ?? [] };
}

export default function WorkflowsView() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'fa' ? 'fa-IR' : 'en-US';
  const configured = useN8n((state) => state.configured);
  const loaded = useN8n((state) => state.loaded);
  const refreshConfig = useN8n((state) => state.refresh);
  const showSettings = useSettings((state) => state.showSettings);

  const [items, setItems] = useState<WorkflowSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkflowDetail | null>(null);
  const [executions, setExecutions] = useState<ExecutionSummary[] | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editor, setEditor] = useState<{ id: string; name: string; nodes: string; connections: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<WorkflowSummary | null>(null);

  const formatDate = useCallback(
    (iso?: string) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : ''),
    [locale],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setItems((await call<WorkflowSummary[]>('list')).data);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('n8n.view.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setDetail(null);
    setExecutions(null);
    try {
      const [wf, ex] = await Promise.all([call<WorkflowDetail>('get', { id }), call<ExecutionSummary[]>('executions', { workflowId: id, limit: 15 })]);
      setDetail(wf.data);
      setExecutions(ex.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('n8n.view.loadFailed'));
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refreshConfig();
  }, [refreshConfig]);
  useEffect(() => {
    if (configured) void load();
  }, [configured, load]);
  useEffect(() => {
    if (selectedId && configured) void loadDetail(selectedId);
    else {
      setDetail(null);
      setExecutions(null);
    }
  }, [selectedId, configured, loadDetail]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((w) => w.name.toLowerCase().includes(q) || w.tags.some((tag) => tag.toLowerCase().includes(q)));
  }, [items, query]);

  const run = async (action: () => Promise<{ notes?: string[] } | void>) => {
    setError('');
    setNotice('');
    try {
      const result = await action();
      if (result && result.notes && result.notes.length) setNotice(t('n8n.view.notes', { notes: result.notes.join('; ') }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('n8n.view.loadFailed'));
    }
  };

  const toggleActive = (id: string, active: boolean) =>
    run(async () => {
      await call('activate', { id, active });
      setItems((current) => current.map((w) => (w.id === id ? { ...w, active } : w)));
      setDetail((current) => (current && current.id === id ? { ...current, active } : current));
    });

  const remove = (workflow: WorkflowSummary) =>
    run(async () => {
      await call('delete', { id: workflow.id });
      setConfirmDelete(null);
      if (selectedId === workflow.id) setSelectedId(null);
      await load();
    });

  const openEditor = (workflow: WorkflowDetail) =>
    setEditor({ id: workflow.id, name: workflow.name, nodes: JSON.stringify(workflow.nodes, null, 2), connections: JSON.stringify(workflow.connections ?? {}, null, 2) });

  if (loaded && !configured) {
    return (
      <section className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <Workflow size={28} strokeWidth={1.6} className="text-accent-purple" aria-hidden />
        <h2 className="text-lg font-semibold text-text-primary">{t('n8n.view.title')}</h2>
        <p className="max-w-sm text-sm text-text-muted">{t('n8n.notConfigured')}</p>
        <button
          type="button"
          onClick={showSettings}
          className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-accent-purple to-accent-blue px-4 py-1.5 text-sm font-semibold text-white transition hover:brightness-110"
        >
          <Settings size={14} strokeWidth={1.8} aria-hidden />
          {t('n8n.openSettings')}
        </button>
      </section>
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-white/10 px-4 py-2.5">
        <h2 className="me-2 flex items-center gap-2 text-sm font-semibold text-text-primary">
          <Workflow size={16} strokeWidth={1.8} className="text-accent-purple" aria-hidden />
          {t('n8n.view.title')}
        </h2>
        <div className="relative min-w-[140px] flex-1">
          <Search size={14} strokeWidth={1.8} aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('n8n.view.search')}
            aria-label={t('n8n.view.search')}
            dir="auto"
            className="field-input !py-1.5 !ps-8 text-sm"
          />
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label={t('n8n.view.refresh')}
          title={t('n8n.view.refresh')}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition hover:bg-white/10 hover:text-text-primary disabled:opacity-50"
        >
          <RefreshCw size={15} strokeWidth={1.8} aria-hidden className={loading ? 'animate-spin' : ''} />
        </button>
      </header>
      {error ? (
        <p role="alert" className="border-b border-amber-300/20 bg-amber-300/[0.06] px-4 py-2 text-xs text-amber-100">
          {error}
        </p>
      ) : null}
      {notice ? <p className="border-b border-white/10 px-4 py-2 text-xs text-text-muted">{notice}</p> : null}
      <div className="flex min-h-0 flex-1">
        <ul className="w-64 shrink-0 overflow-y-auto border-e border-white/10 p-2" aria-label={t('n8n.view.title')}>
          {filtered.length === 0 ? (
            <li className="px-2 py-6 text-center text-xs text-text-muted">{loading ? '' : items.length === 0 ? t('n8n.view.empty') : t('n8n.view.noMatch')}</li>
          ) : null}
          {filtered.map((w) => {
            const selected = w.id === selectedId;
            return (
              <li key={w.id} className="mb-1">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(w.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedId(w.id);
                    }
                  }}
                  className={`flex cursor-pointer flex-col gap-1 rounded-xl border px-3 py-2 transition ${
                    selected ? 'border-accent-purple/50 bg-accent-purple/15' : 'border-transparent hover:border-white/10 hover:bg-white/5'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span dir="auto" className="min-w-0 flex-1 truncate text-sm text-text-primary">
                      {w.name}
                    </span>
                    <Switch on={w.active} label={t('n8n.view.activeToggle')} onChange={(next) => void toggleActive(w.id, next)} />
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[10px] text-text-muted">
                    <span>{formatDate(w.updatedAt)}</span>
                    {w.tags.map((tag) => (
                      <span key={tag} className="rounded-full bg-white/[0.07] px-1.5 py-px">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="min-w-0 flex-1 overflow-y-auto p-4">
          {!selectedId ? (
            <p className="py-10 text-center text-sm text-text-muted">{t('n8n.view.select')}</p>
          ) : detailLoading || !detail ? (
            <div className="flex justify-center py-10 text-text-muted">
              <LoaderCircle size={18} className="animate-spin" aria-hidden />
            </div>
          ) : (
            <Detail
              detail={detail}
              executions={executions ?? []}
              formatDate={formatDate}
              onToggle={(next) => void toggleActive(detail.id, next)}
              onEdit={() => openEditor(detail)}
              onDelete={() => setConfirmDelete(items.find((w) => w.id === detail.id) ?? { id: detail.id, name: detail.name, active: detail.active, tags: [], nodeCount: detail.nodes.length })}
            />
          )}
        </div>
      </div>
      {editor ? (
        <EditorDialog
          initial={editor}
          onClose={() => setEditor(null)}
          onSubmit={async (value) => {
            const result = await call<WorkflowSummary | null>('update', value);
            setEditor(null);
            if (result.notes.length) setNotice(t('n8n.view.notes', { notes: result.notes.join('; ') }));
            await load();
            const id = value.id;
            setSelectedId(id);
            if (id === selectedId) void loadDetail(id);
          }}
        />
      ) : null}
      {confirmDelete ? (
        <Modal onClose={() => setConfirmDelete(null)} labelledBy="n8n-confirm-title">
          <h3 id="n8n-confirm-title" dir="auto" className="text-sm font-semibold text-text-primary">
            {t('n8n.view.confirmTitle', { name: confirmDelete.name })}
          </h3>
          <p className="mt-2 text-xs text-text-muted">{t('n8n.view.confirmBody')}</p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => setConfirmDelete(null)} className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-text-primary transition hover:bg-white/10">
              {t('n8n.view.cancel')}
            </button>
            <button type="button" onClick={() => void remove(confirmDelete)} className="rounded-lg bg-red-500/90 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500">
              {t('n8n.view.delete')}
            </button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onChange(!on);
      }}
      onKeyDown={(event) => event.stopPropagation()}
      className={`relative h-5 w-9 shrink-0 rounded-full transition ${on ? 'bg-emerald-500/80' : 'bg-white/15'}`}
      dir="ltr"
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  );
}

function Modal({ children, onClose, labelledBy }: { children: React.ReactNode; onClose: () => void; labelledBy: string }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onMouseDown={(event) => event.stopPropagation()}
        className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl border border-white/10 bg-[#14141f] p-4 shadow-2xl"
      >
        {children}
      </div>
    </div>
  );
}

function EditorDialog({
  initial,
  onClose,
  onSubmit,
}: {
  initial: { id: string; name: string; nodes: string; connections: string };
  onClose: () => void;
  onSubmit: (value: { id: string; name: string; nodes: unknown; connections: unknown }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial.name);
  const [nodes, setNodes] = useState(initial.nodes);
  const [connections, setConnections] = useState(initial.connections);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError('');
    if (!name.trim()) return setError(t('n8n.view.nameRequired'));
    let parsedNodes: unknown;
    let parsedConnections: unknown;
    try {
      parsedNodes = JSON.parse(nodes);
    } catch {
      return setError(t('n8n.view.invalidJson', { field: t('n8n.view.nodesJson') }));
    }
    try {
      parsedConnections = connections.trim() ? JSON.parse(connections) : {};
    } catch {
      return setError(t('n8n.view.invalidJson', { field: t('n8n.view.connectionsJson') }));
    }
    setBusy(true);
    try {
      await onSubmit({ id: initial.id, name: name.trim(), nodes: parsedNodes, connections: parsedConnections });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('n8n.view.loadFailed'));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} labelledBy="n8n-editor-title">
      <h3 id="n8n-editor-title" className="mb-3 text-sm font-semibold text-text-primary">
        {t('n8n.view.editTitle')}
      </h3>
      <div className="flex flex-col gap-3 text-xs text-text-primary">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('n8n.view.name')}</span>
          <input value={name} onChange={(event) => setName(event.target.value)} dir="auto" className="field-input" autoFocus />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('n8n.view.nodesJson')}</span>
          <textarea value={nodes} onChange={(event) => setNodes(event.target.value)} dir="ltr" spellCheck={false} rows={10} className="field-input resize-y font-mono text-[11px] leading-relaxed" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('n8n.view.connectionsJson')}</span>
          <textarea value={connections} onChange={(event) => setConnections(event.target.value)} dir="ltr" spellCheck={false} rows={4} className="field-input resize-y font-mono text-[11px] leading-relaxed" />
        </label>
        {error ? (
          <p role="alert" className="text-amber-200">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-white/10 px-3 py-1.5 transition hover:bg-white/10">
            {t('n8n.view.cancel')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            className="rounded-lg bg-gradient-to-r from-accent-purple to-accent-blue px-3 py-1.5 font-semibold text-white transition enabled:hover:brightness-110 disabled:opacity-50"
          >
            {t('n8n.view.saveChanges')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Detail({
  detail,
  executions,
  formatDate,
  onToggle,
  onEdit,
  onDelete,
}: {
  detail: WorkflowDetail;
  executions: ExecutionSummary[];
  formatDate: (iso?: string) => string;
  onToggle: (next: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const actionClass = 'flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1 text-xs text-text-primary transition hover:bg-white/10';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 dir="auto" className="min-w-0 flex-1 truncate text-base font-semibold text-text-primary">
          {detail.name}
        </h3>
        <Switch on={detail.active} label={t('n8n.view.activeToggle')} onChange={onToggle} />
        <button type="button" onClick={onEdit} className={actionClass}>
          <Pencil size={13} strokeWidth={1.8} aria-hidden />
          {t('n8n.view.edit')}
        </button>
        <button type="button" onClick={onDelete} className={`${actionClass} text-red-300 hover:!bg-red-500/20`}>
          <Trash size={13} strokeWidth={1.8} aria-hidden />
          {t('n8n.view.delete')}
        </button>
      </div>
      <section>
        <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">{t('n8n.view.graph')}</h4>
        {detail.nodes.length ? <WorkflowGraph nodes={detail.nodes} connections={detail.connections ?? {}} /> : <p className="text-xs text-text-muted">{t('n8n.view.noNodes')}</p>}
      </section>
      <section>
        <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
          {t('n8n.view.nodes')} ({detail.nodes.length})
        </h4>
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto text-xs" dir="ltr">
          {detail.nodes.map((node) => (
            <li key={node.name} className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-2.5 py-1">
              <span className="min-w-0 flex-1 truncate text-text-primary">{node.name}</span>
              <span className="truncate font-mono text-[10px] text-text-muted">{String(node.type).replace('n8n-nodes-base.', '')}</span>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">{t('n8n.view.executions')}</h4>
        {executions.length === 0 ? (
          <p className="text-xs text-text-muted">{t('n8n.view.noExecutions')}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-xs">
            {executions.map((e) => (
              <li key={e.id} className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-2.5 py-1">
                <StatusBadge status={e.status} />
                <span className="flex-1 text-text-muted">{formatDate(e.startedAt)}</span>
                <span className="font-mono text-[10px] text-text-muted/70" dir="ltr">
                  #{e.id}
                  {e.mode ? ' · ' + e.mode : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const known = ['success', 'error', 'running', 'waiting', 'canceled', 'crashed', 'new'].includes(status) ? status : 'unknown';
  const label = t(`n8n.view.status.${known}`);
  const Icon = known === 'success' ? CircleCheck : known === 'error' || known === 'crashed' ? CircleX : known === 'running' ? LoaderCircle : Clock;
  const tone = known === 'success' ? 'text-emerald-300' : known === 'error' || known === 'crashed' ? 'text-red-300' : 'text-amber-200';
  return (
    <span className={`flex w-24 shrink-0 items-center gap-1 ${tone}`}>
      <Icon size={13} strokeWidth={2} aria-hidden className={known === 'running' ? 'animate-spin' : ''} />
      {label}
    </span>
  );
}

const BOX_W = 150;
const BOX_H = 32;
const COL_W = 190;
const ROW_H = 46;

/** Read-only left-to-right graph: columns by distance from the start nodes, curves for connections. */
function WorkflowGraph({ nodes, connections }: { nodes: RawNode[]; connections: Connections }) {
  const layout = useMemo(() => {
    const index = new Map(nodes.map((n, i) => [n.name, i] as const));
    const edges: [string, string][] = [];
    for (const [source, outputs] of Object.entries(connections)) {
      if (!index.has(source)) continue;
      for (const branches of Object.values(outputs ?? {})) {
        for (const branch of branches ?? []) for (const target of branch ?? []) if (index.has(target.node)) edges.push([source, target.node]);
      }
    }
    const level = new Map<string, number>(nodes.map((n) => [n.name, 0] as [string, number]));
    for (let pass = 0; pass < nodes.length; pass += 1) {
      let changed = false;
      for (const [a, b] of edges) {
        const next = (level.get(a) ?? 0) + 1;
        if (next > (level.get(b) ?? 0) && next < nodes.length) {
          level.set(b, next);
          changed = true;
        }
      }
      if (!changed) break;
    }
    const rows = new Map<number, number>();
    const pos = new Map<string, { x: number; y: number }>();
    for (const n of nodes) {
      const l = level.get(n.name) ?? 0;
      const r = rows.get(l) ?? 0;
      rows.set(l, r + 1);
      pos.set(n.name, { x: 8 + l * COL_W, y: 8 + r * ROW_H });
    }
    const width = 16 + (Math.max(...level.values()) + 1) * COL_W - (COL_W - BOX_W);
    const height = 16 + Math.max(...rows.values()) * ROW_H - (ROW_H - BOX_H);
    return { edges, pos, width, height };
  }, [nodes, connections]);

  return (
    <div className="overflow-auto rounded-xl border border-white/10 bg-black/20 p-1" dir="ltr">
      <svg width={layout.width} height={layout.height} role="img" aria-label="workflow graph">
        <defs>
          <marker id="n8n-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0 L8 4 L0 8 z" fill="rgba(180,170,255,0.8)" />
          </marker>
        </defs>
        {layout.edges.map(([a, b], i) => {
          const from = layout.pos.get(a)!;
          const to = layout.pos.get(b)!;
          const x1 = from.x + BOX_W;
          const y1 = from.y + BOX_H / 2;
          const x2 = to.x;
          const y2 = to.y + BOX_H / 2;
          const mid = (x1 + x2) / 2;
          return <path key={`${a}>${b}${i}`} d={`M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`} fill="none" stroke="rgba(180,170,255,0.55)" strokeWidth="1.5" markerEnd="url(#n8n-arrow)" />;
        })}
        {nodes.map((n) => {
          const p = layout.pos.get(n.name)!;
          const trigger = /trigger|webhook|cron|schedule/i.test(String(n.type));
          return (
            <g key={n.name} transform={`translate(${p.x} ${p.y})`}>
              <title>{`${n.name} (${String(n.type)})`}</title>
              <rect width={BOX_W} height={BOX_H} rx="9" fill={trigger ? 'rgba(108,92,231,0.28)' : 'rgba(255,255,255,0.07)'} stroke={trigger ? 'rgba(139,124,246,0.8)' : 'rgba(255,255,255,0.18)'} />
              <text x="10" y={BOX_H / 2 + 4} fontSize="11" fill="#e8e8ed">
                {n.name.length > 22 ? n.name.slice(0, 21) + '…' : n.name}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
