import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { includes, isArray, isEmpty, startsWith, trim } from 'lodash-es';
import {
  ArrowLeft,
  Bot,
  Brain,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Link,
  Plug,
  RefreshCw,
  Settings,
  Trash,
} from 'lucide-react';
import { API_PRESETS, DEFAULT_CONTEXT_SIZE, normalizeContextSize, useSettings, type ApiPreset } from '@/store/settingsStore';
import { apiKeyRequired } from '../../../electron/shared';
import { useTranslation } from 'react-i18next';
import { useThinkingOffSupported } from '@/lib/thinkingSupport';
import ModelSelect from '@/components/ui/ModelSelect';
import { getConnectionContextKey, refreshModelContext, useDetectedModelContext } from '@/lib/modelContext';
import { FALLBACK_CONTEXT_SIZE, formatModelContext } from '@/lib/knownModelContext';
import McpSettingsSection from '@/components/settings/McpSettingsSection';
import { useUpdates } from '@/store/updateStore';
import { updatePending } from '@/components/updates/UpdateNotice';

export default function SettingsView() {
  const { t } = useTranslation();
  const showChat = useSettings((state) => state.showChat);

  return (
    <section className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-text-primary">
              <Settings size={18} strokeWidth={1.8} className="text-accent-purple" aria-hidden />
              {t('settings.title')}
            </h2>
            <p className="mt-1 text-sm text-text-muted">{t('settings.saved')}</p>
          </div>
          <button
            type="button"
            onClick={showChat}
            className="flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-text-primary transition hover:bg-white/10"
          >
            <ArrowLeft size={14} strokeWidth={1.8} aria-hidden className="rtl:-scale-x-100" />
            {t('settings.back')}
          </button>
        </div>

        <SettingsTabs />
      </div>
    </section>
  );
}

type SettingsTabId = 'model' | 'general';
const SETTINGS_TABS: { id: SettingsTabId; labelKey: string; icon: ReactNode }[] = [
  { id: 'model', labelKey: 'settings.tabModel', icon: <Bot size={15} strokeWidth={1.8} aria-hidden /> },
  { id: 'general', labelKey: 'settings.tabGeneral', icon: <Settings size={15} strokeWidth={1.8} aria-hidden /> },
];

/** Grouped settings tabs. The last opened tab is remembered. */
function SettingsTabs() {
  const { t } = useTranslation();
  const saved = useSettings((state) => state.settingsTab);
  const setSettingsTab = useSettings((state) => state.setSettingsTab);
  const tab: SettingsTabId = saved === 'integrations'
    ? 'general'
    : SETTINGS_TABS.some((item) => item.id === saved) ? (saved as SettingsTabId) : 'model';
  const updateBadge = updatePending(useUpdates((state) => state.state?.phase));

  // Links to the removed Integrations tab open General at the MCP servers section.
  useEffect(() => {
    const handleLink = () => {
      const hash = window.location.hash;
      if (hash === '#settings-integrations' || hash === '#settings/integrations' || hash === '#integrations' || hash === '#settings-mcp') {
        setSettingsTab('integrations');
      }
    };
    handleLink();
    window.addEventListener('hashchange', handleLink);
    return () => window.removeEventListener('hashchange', handleLink);
  }, [setSettingsTab]);

  useEffect(() => {
    if (saved !== 'integrations') return;
    const frame = requestAnimationFrame(() => {
      document.getElementById('settings-mcp')?.scrollIntoView({ block: 'start' });
      setSettingsTab('general');
    });
    return () => cancelAnimationFrame(frame);
  }, [saved, setSettingsTab]);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const rtl = document.documentElement.dir === 'rtl';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (event.key !== forward && event.key !== back) return;
    event.preventDefault();
    const index = SETTINGS_TABS.findIndex((item) => item.id === tab);
    const next = SETTINGS_TABS[(index + (event.key === forward ? 1 : -1) + SETTINGS_TABS.length) % SETTINGS_TABS.length];
    setSettingsTab(next.id);
    document.getElementById('settings-tab-' + next.id)?.focus();
  };

  return (
    <>
      <div
        role="tablist"
        aria-label={t('settings.title')}
        onKeyDown={onKey}
        className="flex gap-1 overflow-x-auto rounded-xl border border-white/[0.08] bg-white/[0.03] p-1"
      >
        {SETTINGS_TABS.map((item) => {
          const selected = item.id === tab;
          return (
            <button
              key={item.id}
              id={'settings-tab-' + item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={'settings-panel-' + item.id}
              tabIndex={selected ? 0 : -1}
              onClick={() => setSettingsTab(item.id)}
              className={'flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium transition ' + (
                selected
                  ? 'bg-accent-purple/20 text-text-primary ring-1 ring-accent-purple/40'
                  : 'text-text-muted hover:bg-white/[0.06] hover:text-text-primary'
              )}
            >
              {item.icon}
              <span className="truncate">{t(item.labelKey)}</span>
              {item.id === 'general' && updateBadge ? (
                <span aria-label={t('updates.badge')} title={t('updates.badge')} className="h-2 w-2 shrink-0 rounded-full bg-accent-blue" />
              ) : null}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={'settings-panel-' + tab} aria-labelledby={'settings-tab-' + tab} className="flex flex-col gap-5">
        {tab === 'model' ? (
          <>
            <ModelConnection />
            <ThinkingSection />
          </>
        ) : null}
        {tab === 'general' ? (
          <>
            <InputModeSection />
            <div id="settings-mcp" className="flex scroll-mt-6 flex-col gap-5">
              <McpSettingsSection />
            </div>
            <UpdatesSection />
          </>
        ) : null}
      </div>
    </>
  );
}

function ThinkingSection() {
  const { t } = useTranslation();
  const on = useSettings((state) => state.deepThinking !== false);
  const setDeepThinking = useSettings((state) => state.setDeepThinking);
  const canTurnOff = useThinkingOffSupported();
  if (!canTurnOff) return null;
  return (
    <SettingsCard title={t('thinking.label')} icon={<BrainIcon />}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs leading-relaxed text-text-muted">{t('thinking.settingsHint')}</p>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={t('thinking.label')}
          onClick={() => setDeepThinking(!on)}
          className={'relative h-6 w-11 shrink-0 rounded-full transition ' + (on ? 'bg-accent-purple' : 'bg-white/15')}
        >
          <span
            className={'absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ' + (on ? 'start-[22px]' : 'start-0.5')}
          />
        </button>
      </div>
    </SettingsCard>
  );
}

function BrainIcon() {
  return <Brain size={15} strokeWidth={1.8} aria-hidden />;
}

function UpdatesSection() {
  const { t } = useTranslation();
  const state = useUpdates((s) => s.state);
  const initUpdates = useUpdates((s) => s.init);
  const autoUpdate = useSettings((s) => s.autoUpdate);
  const setAutoUpdate = useSettings((s) => s.setAutoUpdate);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    initUpdates();
  }, [initUpdates]);

  const mode = state?.mode;
  const phase = state?.phase ?? 'idle';
  const version = state?.latestVersion ?? '';
  const dev = mode === 'dev';
  const busy = phase === 'checking' || phase === 'downloading';
  const percent = state?.progress ?? null;

  let status = t('updates.statusIdle');
  let tone = 'text-text-muted';
  if (dev) status = t('updates.statusDev');
  else if (phase === 'checking') status = t('updates.statusChecking');
  else if (phase === 'up-to-date') status = t('updates.statusUpToDate');
  else if (phase === 'available') status = t('updates.statusAvailable', { version });
  else if (phase === 'downloading')
    status = percent === null ? t('updates.statusDownloadingUnknown', { version }) : t('updates.statusDownloading', { version, percent });
  else if (phase === 'ready') {
    status = t('updates.statusReady', { version });
    tone = 'text-emerald-300';
  } else if (phase === 'error') {
    status = t('updates.statusError', { error: state?.error ?? '' });
    tone = 'text-amber-200';
  }

  const hint = mode === 'manual' ? t('updates.hintManual') : t('updates.hintAuto');

  const install = async () => {
    setActionError('');
    const result = await window.electronAPI?.updates.install();
    if (result && !result.ok) setActionError(result.error || t('updates.installFailed'));
  };

  return (
    <SettingsCard title={t('updates.title')} icon={<Download size={15} strokeWidth={1.8} aria-hidden />}>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-text-muted">{t('updates.currentVersion')}</span>
        <span dir="ltr" className="font-medium text-text-primary">
          {state?.currentVersion ? `v${state.currentVersion}` : '–'}
        </span>
      </div>
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <span id="auto-update-label" className="text-sm font-medium text-text-primary">
            {t('updates.auto')}
          </span>
          <span className="text-xs text-text-muted">{t('updates.autoHint')}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={autoUpdate}
          aria-labelledby="auto-update-label"
          onClick={() => setAutoUpdate(!autoUpdate)}
          className={`mt-0.5 flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition ${
            autoUpdate ? 'justify-end border-accent-purple/60 bg-accent-purple/70' : 'justify-start border-white/15 bg-white/10'
          }`}
        >
          <span className="h-[18px] w-[18px] rounded-full bg-white shadow" />
        </button>
      </div>
      {phase === 'downloading' && percent !== null ? (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-1.5 w-full overflow-hidden rounded-full bg-white/10"
        >
          <div className="h-full rounded-full bg-gradient-to-r from-accent-purple to-accent-blue transition-[width]" style={{ width: `${percent}%` }} />
        </div>
      ) : null}
      <p role="status" className={`text-sm ${tone}`}>
        {status}
      </p>
      {dev ? null : <p className="-mt-2 text-xs text-text-muted">{hint}</p>}
      {actionError ? <p className="text-sm text-amber-200">{actionError}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {phase === 'ready' ? (
          <button
            type="button"
            onClick={() => void install()}
            className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-accent-purple to-accent-blue px-4 py-1.5 text-sm font-semibold text-white transition hover:brightness-110"
          >
            <RefreshCw size={14} strokeWidth={2} aria-hidden />
            {t('updates.install')}
          </button>
        ) : null}
        {phase === 'available' ? (
          <button
            type="button"
            onClick={() => void window.electronAPI?.updates.openRelease()}
            className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-accent-purple to-accent-blue px-4 py-1.5 text-sm font-semibold text-white transition hover:brightness-110"
          >
            <Download size={14} strokeWidth={2} aria-hidden />
            {t('updates.download')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            setActionError('');
            void window.electronAPI?.updates.check();
          }}
          disabled={dev || busy || !state}
          className="flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-1.5 text-sm text-text-primary transition enabled:hover:bg-white/10 disabled:opacity-40"
        >
          <RefreshCw size={14} strokeWidth={2} aria-hidden className={phase === 'checking' ? 'animate-spin' : ''} />
          {t('updates.checkNow')}
        </button>
      </div>
    </SettingsCard>
  );
}

/** Trimmed, non-empty model ids with duplicates removed, keeping the first occurrence and its order. */
function uniqueModelIds(list: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const id = trim(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function ModelConnection() {
  const { t, i18n } = useTranslation();
  const apiBaseUrl = useSettings((state) => state.apiBaseUrl);
  const apiPreset = useSettings((state) => state.apiPreset);
  const setApiPreset = useSettings((state) => state.setApiPreset);
  const apiKey = useSettings((state) => state.apiKey);
  const useApiKey = useSettings((state) => state.useApiKey !== false);
  const setUseApiKey = useSettings((state) => state.setUseApiKey);
  const model = useSettings((state) => state.model);
  const contextSize = useSettings((state) => state.contextSize);
  const detectedContext = useDetectedModelContext();
  const setApiBaseUrl = useSettings((state) => state.setApiBaseUrl);
  const setApiKey = useSettings((state) => state.setApiKey);
  const setModel = useSettings((state) => state.setModel);
  const setContextSize = useSettings((state) => state.setContextSize);
  const [revealKey, setRevealKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  /** Connection whose model list was fetched successfully; null before any successful fetch. */
  const [fetchedConnection, setFetchedConnection] = useState<string | null>(null);
  const [modelContexts, setModelContexts] = useState<Record<string, number>>({});
  const [modelsError, setModelsError] = useState('');
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const lastLoadRef = useRef(0);
  const [contextDraft, setContextDraft] = useState(String(contextSize || DEFAULT_CONTEXT_SIZE));

  useEffect(() => {
    setContextDraft(String(contextSize || DEFAULT_CONTEXT_SIZE));
  }, [contextSize]);

  const url = trim(apiBaseUrl);
  const urlReady = isEmpty(url) || startsWith(url, 'https://') || startsWith(url, 'http://');
  const keySaved = !isEmpty(apiKey);
  const keyOptional = !useApiKey || !apiKeyRequired(url, useApiKey);
  const requestKey = useApiKey ? trim(apiKey) : '';
  const contextValid = normalizeContextSize(contextDraft) !== null;
  const contextCurrent = detectedContext.key === getConnectionContextKey();
  const modelContextDefault = contextCurrent ? detectedContext.context : null;
  const contextDefault = modelContextDefault ?? FALLBACK_CONTEXT_SIZE;
  const contextHint = !model.trim()
    ? t('settings.contextNoModel', { fallback: formatModelContext(FALLBACK_CONTEXT_SIZE) })
    : modelContextDefault
      ? t('settings.contextHint', { model: model.trim(), context: formatModelContext(modelContextDefault) })
      : !contextCurrent || detectedContext.loading
        ? t('settings.contextLoading', { model: model.trim() })
        : t('settings.contextUnknown', { model: model.trim(), fallback: formatModelContext(FALLBACK_CONTEXT_SIZE) });
  const connection = JSON.stringify([url, requestKey, useApiKey]);
  const modelsFetched = fetchedConnection === connection;
  // Before a successful fetch, keep the saved model visible. Afterwards, only show models the server returned.
  const modelOptions = uniqueModelIds(
    modelsFetched ? models : !isEmpty(model) ? [model] : [],
  ).sort((x, y) => x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }));

  const commitContext = () => {
    const parsed = normalizeContextSize(contextDraft);
    if (parsed === null) {
      if (isEmpty(trim(contextDraft))) {
        setContextSize(contextDefault);
        setContextDraft(String(contextDefault));
      }
      return;
    }
    setContextSize(parsed);
    setContextDraft(String(parsed));
  };

  const loadModels = async () => {
    // Opening the dropdown repeatedly refetches at most once every 5 seconds.
    if (loadingRef.current || Date.now() - lastLoadRef.current < 5000) return;
    loadingRef.current = true;
    lastLoadRef.current = Date.now();
    setLoading(true);
    setModelsError('');
    const result = await window.electronAPI?.listModels(url, requestKey, useApiKey).catch(() => null);
    loadingRef.current = false;
    setLoading(false);
    const current = useSettings.getState();
    const currentUseKey = current.useApiKey !== false;
    const currentConnection = JSON.stringify([
      trim(current.apiBaseUrl),
      currentUseKey ? trim(current.apiKey) : '',
      currentUseKey,
    ]);
    // Ignore a response for a server or key that is no longer selected.
    if (currentConnection !== connection) {
      lastLoadRef.current = 0;
      return;
    }
    if (!result) {
      setModelsError(t('settings.modelsUnavailable'));
      return;
    }
    if (!result.ok || !isArray(result.models)) {
      setModelsError(result.error || t('settings.modelsFailed'));
      return;
    }
    // Each fetch replaces the list (never appends), deduplicated and in a stable order.
    const fetched = uniqueModelIds(result.models);
    setModels(fetched);
    setFetchedConnection(connection);
    const contexts = result.contexts ?? {};
    setModelContexts(contexts);
    if (current.model && !includes(fetched, current.model)) {
      setModel('');
    } else if (current.model) {
      void applyModelContext(current.model, contexts);
    }
  };

  /** Uses the context window the provider reports for this model, if any; otherwise leaves the setting as it is. */
  const applyModelContext = async (name: string, known: Record<string, number> = modelContexts) => {
    if (name !== useSettings.getState().model) return;
    await refreshModelContext(Object.prototype.hasOwnProperty.call(known, name) ? known[name] : null);
  };

  return (
    <SettingsCard title={t('settings.modelConnection')} icon={<Bot size={15} strokeWidth={1.8} aria-hidden />}>
      <Field label={t('settings.provider')} hint={apiPreset === 'custom' ? t('settings.providerCustomHint') : t('settings.providerUses', { url: apiBaseUrl })} icon={<Link size={14} strokeWidth={1.8} aria-hidden />}>
        <ModelSelect
          value={apiPreset}
          options={API_PRESETS.map((p) => p.id)}
          labels={{ gpt: t('settings.presetGpt'), claude: t('settings.presetClaude'), gemini: t('settings.presetGemini'), custom: t('settings.presetCustom') }}
          placeholder={t('settings.chooseProvider')}
          allowEmpty={false}
          onChange={(next) => {
            setApiPreset(next as ApiPreset);
            setModels([]);
            setFetchedConnection(null);
          }}
          ariaLabel={t('settings.provider')}
        />
        {apiPreset === 'custom' ? (
          <input
            value={apiBaseUrl}
            onChange={(event) => setApiBaseUrl(event.target.value)}
            placeholder="https://api.example.com/v1"
            aria-label={t('settings.customUrl')}
            className="field-input"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            dir="ltr"
          />
        ) : null}
        {urlReady ? null : (
          <p className="text-xs text-amber-200/90">{t('settings.badUrl')}</p>
        )}
      </Field>
      <Field
        label={t('settings.apiKey')}
        hint={!useApiKey ? t('settings.keyOff') : keySaved ? t('settings.keySaved') : keyOptional ? t('settings.keyOptional') : t('settings.noKey')}
        icon={<KeyRound size={14} strokeWidth={1.8} aria-hidden />}
      >
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs leading-relaxed text-text-muted">{t('settings.useApiKeyHint')}</p>
          <button
            type="button"
            role="switch"
            aria-checked={useApiKey}
            aria-label={t('settings.useApiKey')}
            onClick={() => setUseApiKey(!useApiKey)}
            className={'relative h-6 w-11 shrink-0 rounded-full transition ' + (useApiKey ? 'bg-accent-purple' : 'bg-white/15')}
          >
            <span
              className={'absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ' + (useApiKey ? 'start-[22px]' : 'start-0.5')}
            />
          </button>
        </div>
        <div className="relative">
          <input
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            onBlur={() => setApiKey(trim(apiKey))}
            type={revealKey ? 'text' : 'password'}
            placeholder={t('settings.pasteKey')}
            className="field-input w-full"
            style={{ paddingRight: "2.5rem" }}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            dir="ltr"
            disabled={!useApiKey}
          />
          <button
            type="button"
            onClick={() => setRevealKey((current) => !current)}
            aria-label={revealKey ? t('settings.hideKey') : t('settings.showKey')}
            title={revealKey ? t('settings.hideKey') : t('settings.showKey')}
            aria-pressed={revealKey}
            disabled={!useApiKey}
            className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-text-muted transition hover:bg-white/10 hover:text-text-primary disabled:opacity-40"
          >
            {revealKey ? <EyeOff size={15} strokeWidth={1.8} aria-hidden /> : <Eye size={15} strokeWidth={1.8} aria-hidden />}
          </button>
        </div>
        <button
          type="button"
          onClick={() => setApiKey('')}
          disabled={!keySaved || !useApiKey}
          className="flex items-center gap-1 self-start text-xs text-text-muted transition enabled:hover:text-text-primary disabled:opacity-40"
        >
          <Trash size={12} strokeWidth={1.8} aria-hidden />
          {t('settings.removeKey')}
        </button>
      </Field>
      <Field label={t('settings.model')} hint={t('settings.modelHint')}>
        <ModelSelect
          value={model}
          options={modelOptions}
          placeholder={t('settings.chooseModel')}
          onOpen={() => void loadModels()}
          loading={loading}
          loadingLabel={t('settings.fetching')}
          error={modelsError}
          onChange={(next) => {
            const chosen = includes(modelOptions, next) ? next : '';
            setModel(chosen);
            if (chosen) void applyModelContext(chosen);
          }}
          ariaLabel={t('settings.model')}
        />
      </Field>
      <Field
        label={t('settings.contextSize')}
        hint={contextHint}
      >
        <input
          value={contextDraft}
          onChange={(event) => setContextDraft(event.target.value)}
          onBlur={commitContext}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitContext();
            }
          }}
          inputMode="numeric"
          placeholder={String(contextDefault)}
          aria-invalid={!contextValid}
          className={`field-input ${contextValid ? '' : 'border-amber-300/60'}`}
          spellCheck={false}
        />
        {contextValid ? null : (
          <p className="text-xs text-amber-200/90">{t('settings.contextInvalid')}</p>
        )}
      </Field>
    </SettingsCard>
  );
}

function InputModeSection() {
  const { t } = useTranslation();
  const inputMode = useSettings((state) => state.inputMode ?? 'auto');
  const setInputMode = useSettings((state) => state.setInputMode);
  const options: { id: 'auto' | 'background' | 'real'; label: string }[] = [
    { id: 'auto', label: t('settings.inputAuto') },
    { id: 'background', label: t('settings.inputBackground') },
    { id: 'real', label: t('settings.inputReal') },
  ];
  return (
    <SettingsCard title={t('settings.inputMode')}>
      <p className="text-xs leading-relaxed text-text-muted">{t('settings.inputModeHint')}</p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('settings.inputMode')}>
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={inputMode === option.id}
            onClick={() => setInputMode(option.id)}
            className={`rounded-lg border px-3 py-1.5 text-xs transition ${
              inputMode === option.id ? 'border-accent-purple/60 bg-accent-purple/20 text-text-primary' : 'border-white/10 text-text-muted hover:bg-white/10'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </SettingsCard>
  );
}

function SettingsCard({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="glass-bubble-assistant flex flex-col gap-4 rounded-2xl p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold tracking-wide text-text-primary">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  );
}

function Field({ label, hint, icon, children }: { label: string; hint: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 text-sm text-text-primary">
      <span className="flex items-center gap-1.5 font-medium">
        {icon ? <span className="text-text-muted">{icon}</span> : null}
        {label}
      </span>
      {children}
      <span className="text-xs text-text-muted">{hint}</span>
    </div>
  );
}
