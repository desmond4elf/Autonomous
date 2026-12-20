import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Pencil, Plus, RefreshCw, Server, Trash, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type McpServer = {
  id: string;
  name: string;
  type: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error: string;
  tools: { name: string; description: string; annotations?: { readOnlyHint?: boolean } }[];
};

interface FormState {
  id?: string;
  name: string;
  type: 'stdio' | 'http';
  command: string;
  args: string;
  env: string;
  cwd: string;
  url: string;
  headers: string;
}

const EMPTY_FORM: FormState = { name: '', type: 'stdio', command: '', args: '', env: '', cwd: '', url: '', headers: '' };

function pairsToText(record?: Record<string, string>): string {
  return Object.entries(record ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function textToPairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index <= 0) continue;
    out[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return out;
}

/** Splits an args line on spaces, keeping quoted parts together. */
function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function joinArgs(args?: string[]): string {
  return (args ?? []).map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
}

const inputClass = 'field-input w-full';
const smallButton =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-text-muted transition hover:bg-white/10 hover:text-text-primary disabled:opacity-40';

/** Settings → Integrations: MCP servers list, add/edit form and JSON import. */
export default function McpSettingsSection() {
  const { t } = useTranslation();
  const [servers, setServers] = useState<McpServer[]>([]);
  const [form, setForm] = useState<FormState | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const api = window.electronAPI?.mcp;
    if (!api) return;
    void api.list().then((list) => setServers(list as McpServer[])).catch(() => undefined);
    return api.onState((list) => setServers(list as McpServer[]));
  }, []);

  const run = async (action: () => Promise<unknown> | undefined) => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      if (Array.isArray(result)) setServers(result as McpServer[]);
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
      setMessage({ kind: 'error', text });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (server: McpServer) => {
    setImportOpen(false);
    setForm({
      id: server.id,
      name: server.name,
      type: server.type,
      command: server.command ?? '',
      args: joinArgs(server.args),
      env: pairsToText(server.env),
      cwd: server.cwd ?? '',
      url: server.url ?? '',
      headers: pairsToText(server.headers),
    });
  };

  const submitForm = async () => {
    if (!form) return;
    const payload =
      form.type === 'stdio'
        ? { id: form.id, name: form.name.trim(), type: 'stdio', command: form.command.trim(), args: splitArgs(form.args), env: textToPairs(form.env), cwd: form.cwd.trim() || undefined }
        : { id: form.id, name: form.name.trim(), type: 'http', url: form.url.trim(), headers: textToPairs(form.headers) };
    const ok = await run(() => window.electronAPI?.mcp?.save(payload));
    if (ok) setForm(null);
  };

  const doImport = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await window.electronAPI?.mcp?.importJson(importText);
      if (result) {
        setServers(result.servers as McpServer[]);
        setMessage({ kind: 'ok', text: t('mcp.imported', { count: result.imported }) });
        setImportText('');
        setImportOpen(false);
      }
    } catch (error) {
      const text = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
      setMessage({ kind: 'error', text });
    } finally {
      setBusy(false);
    }
  };

  const statusPill = (server: McpServer) => {
    if (!server.enabled) return { text: t('mcp.statusDisabled'), cls: 'bg-white/[0.06] text-text-muted' };
    if (server.status === 'connected') return { text: t('mcp.statusConnected', { count: server.tools.length }), cls: 'bg-emerald-400/15 text-emerald-300' };
    if (server.status === 'connecting') return { text: t('mcp.statusConnecting'), cls: 'bg-accent-blue/15 text-accent-blue' };
    if (server.status === 'error') return { text: t('mcp.statusError'), cls: 'bg-red-400/15 text-red-300' };
    return { text: t('mcp.statusDisconnected'), cls: 'bg-white/[0.06] text-text-muted' };
  };

  return (
    <section className="glass-bubble-assistant flex flex-col gap-4 rounded-2xl p-4">
      <div className="flex items-center gap-2">
        <h3 className="flex flex-1 items-center gap-2 text-sm font-semibold tracking-wide text-text-primary">
          <Server size={15} strokeWidth={1.8} aria-hidden />
          {t('mcp.title')}
        </h3>
        <button
          type="button"
          onClick={() => {
            setForm(null);
            setImportOpen((v) => !v);
          }}
          className="flex items-center gap-1.5 rounded-xl border border-white/10 px-2.5 py-1 text-xs text-text-primary transition hover:bg-white/10"
        >
          <Upload size={13} strokeWidth={1.8} aria-hidden />
          {t('mcp.import')}
        </button>
        <button
          type="button"
          onClick={() => {
            setImportOpen(false);
            setForm({ ...EMPTY_FORM });
          }}
          className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-accent-purple to-accent-blue px-2.5 py-1 text-xs font-semibold text-white transition hover:brightness-110"
        >
          <Plus size={13} strokeWidth={2} aria-hidden />
          {t('mcp.add')}
        </button>
      </div>
      <p className="-mt-2 text-xs text-text-muted">{t('mcp.hint')}</p>

      {servers.length === 0 ? <p className="text-xs text-text-muted/70">{t('mcp.empty')}</p> : null}

      <div className="flex flex-col gap-2">
        {servers.map((server) => {
          const pill = statusPill(server);
          const isOpen = Boolean(expanded[server.id]);
          return (
            <div key={server.id} className="rounded-xl border border-white/10 bg-black/20 px-3 py-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setExpanded((e) => ({ ...e, [server.id]: !isOpen }))}
                  aria-label={t('mcp.tools')}
                  className={smallButton}
                  disabled={server.tools.length === 0}
                >
                  {isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden className="rtl:-scale-x-100" />}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm text-text-primary" dir="auto">
                      {server.name}
                    </span>
                    <span className="shrink-0 rounded-md border border-white/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-text-muted">
                      {server.type === 'stdio' ? t('mcp.stdio') : t('mcp.http')}
                    </span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${pill.cls}`}>{pill.text}</span>
                  </div>
                  <div className="truncate text-[11px] text-text-muted" dir="ltr" title={server.type === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : server.url}>
                    {server.type === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : server.url}
                  </div>
                  {server.enabled && server.status === 'error' && server.error ? (
                    <div className="truncate text-[11px] text-red-300/90" dir="ltr" title={server.error}>
                      {server.error}
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={server.enabled}
                  aria-label={server.enabled ? t('mcp.disable') : t('mcp.enable')}
                  title={server.enabled ? t('mcp.disable') : t('mcp.enable')}
                  disabled={busy}
                  onClick={() => void run(() => window.electronAPI?.mcp?.toggle(server.id, !server.enabled))}
                  className={`relative h-5 w-9 shrink-0 rounded-full transition ${server.enabled ? 'bg-accent-purple' : 'bg-white/15'}`}
                >
                  <span
                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${server.enabled ? 'left-[18px]' : 'left-0.5'}`}
                  />
                </button>
                <button
                  type="button"
                  className={smallButton}
                  disabled={busy || !server.enabled}
                  onClick={() => void run(() => window.electronAPI?.mcp?.reconnect(server.id))}
                  aria-label={t('mcp.reconnect')}
                  title={t('mcp.reconnect')}
                >
                  <RefreshCw size={13} strokeWidth={1.8} aria-hidden className={server.status === 'connecting' ? 'animate-spin' : ''} />
                </button>
                <button type="button" className={smallButton} onClick={() => startEdit(server)} aria-label={t('mcp.edit')} title={t('mcp.edit')}>
                  <Pencil size={13} strokeWidth={1.8} aria-hidden />
                </button>
                <button
                  type="button"
                  className={`${smallButton} hover:text-red-300`}
                  disabled={busy}
                  onClick={() => void run(() => window.electronAPI?.mcp?.delete(server.id))}
                  aria-label={t('mcp.delete')}
                  title={t('mcp.delete')}
                >
                  <Trash size={13} strokeWidth={1.8} aria-hidden />
                </button>
              </div>
              {isOpen && server.tools.length ? (
                <ul className="mt-2 flex flex-col gap-1 border-t border-white/10 pt-2" dir="ltr">
                  {server.tools.map((tool) => (
                    <li key={tool.name} className="text-[11px]">
                      <span className="font-mono text-text-primary">{tool.name}</span>
                      {tool.annotations?.readOnlyHint ? <span className="ms-1.5 text-emerald-300/80">{t('mcp.readOnly')}</span> : null}
                      {tool.description ? <span className="ms-1.5 text-text-muted">{tool.description.split('\n')[0].slice(0, 160)}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>

      {form ? (
        <div className="flex flex-col gap-3 rounded-xl border border-accent-purple/30 bg-black/20 p-3">
          <div className="text-xs font-semibold text-text-primary">{form.id ? t('mcp.editTitle') : t('mcp.addTitle')}</div>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t('mcp.name')}
            <input className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} dir="auto" />
          </label>
          <div className="flex gap-1 rounded-xl bg-white/[0.04] p-1">
            {(['stdio', 'http'] as const).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => setForm({ ...form, type })}
                className={`flex-1 rounded-lg px-2 py-1 text-xs transition ${form.type === type ? 'bg-white/10 text-text-primary' : 'text-text-muted hover:text-text-primary'}`}
              >
                {type === 'stdio' ? t('mcp.stdio') : t('mcp.http')}
              </button>
            ))}
          </div>
          {form.type === 'stdio' ? (
            <>
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                {t('mcp.command')}
                <input className={inputClass} value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} placeholder="npx" dir="ltr" spellCheck={false} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                {t('mcp.args')}
                <input className={inputClass} value={form.args} onChange={(e) => setForm({ ...form, args: e.target.value })} placeholder="-y @modelcontextprotocol/server-filesystem ." dir="ltr" spellCheck={false} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                {t('mcp.env')}
                <textarea className={`${inputClass} min-h-[56px] font-mono text-xs`} value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} placeholder={'KEY=value'} dir="ltr" spellCheck={false} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                {t('mcp.cwd')}
                <input className={inputClass} value={form.cwd} onChange={(e) => setForm({ ...form, cwd: e.target.value })} dir="ltr" spellCheck={false} />
              </label>
            </>
          ) : (
            <>
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                {t('mcp.url')}
                <input className={inputClass} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://example.com/mcp" dir="ltr" spellCheck={false} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                {t('mcp.headers')}
                <textarea className={`${inputClass} min-h-[56px] font-mono text-xs`} value={form.headers} onChange={(e) => setForm({ ...form, headers: e.target.value })} placeholder={'Authorization=Bearer ...'} dir="ltr" spellCheck={false} />
              </label>
            </>
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void submitForm()}
              className="rounded-xl bg-gradient-to-r from-accent-purple to-accent-blue px-4 py-1.5 text-sm font-semibold text-white transition enabled:hover:brightness-110 disabled:opacity-40"
            >
              {t('mcp.save')}
            </button>
            <button type="button" onClick={() => setForm(null)} className="rounded-xl border border-white/10 px-3 py-1.5 text-sm text-text-primary transition hover:bg-white/10">
              {t('mcp.cancel')}
            </button>
          </div>
        </div>
      ) : null}

      {importOpen ? (
        <div className="flex flex-col gap-2 rounded-xl border border-accent-blue/30 bg-black/20 p-3">
          <div className="text-xs font-semibold text-text-primary">{t('mcp.importTitle')}</div>
          <p className="text-[11px] text-text-muted">{t('mcp.importHint')}</p>
          <textarea
            className={`${inputClass} min-h-[120px] font-mono text-xs`}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={'{\n  "mcpServers": {\n    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem"] }\n  }\n}'}
            dir="ltr"
            spellCheck={false}
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || !importText.trim()}
              onClick={() => void doImport()}
              className="rounded-xl bg-gradient-to-r from-accent-purple to-accent-blue px-4 py-1.5 text-sm font-semibold text-white transition enabled:hover:brightness-110 disabled:opacity-40"
            >
              {t('mcp.importAction')}
            </button>
            <button type="button" onClick={() => setImportOpen(false)} className="rounded-xl border border-white/10 px-3 py-1.5 text-sm text-text-primary transition hover:bg-white/10">
              {t('mcp.cancel')}
            </button>
          </div>
        </div>
      ) : null}

      {message ? (
        <p role="status" className={`text-sm ${message.kind === 'ok' ? 'text-emerald-300' : 'text-amber-200'}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
