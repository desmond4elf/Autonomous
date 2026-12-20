import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import { trim } from 'lodash-es';
import { isOllamaBaseUrl, OLLAMA_BASE_URL } from '../../electron/shared';

export type AppPanel = 'chat' | 'settings' | 'workflows';

export type Language = 'en' | 'fa';

export const SIDEBAR_RAIL_WIDTH = 56;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 480;
export const SIDEBAR_DEFAULT_WIDTH = 288;

export function clampSidebarWidth(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, n)));
}

export type ApiPreset = 'ollama' | 'gpt' | 'claude' | 'custom';

export const API_PRESETS: { id: ApiPreset; label: string; url: string }[] = [
  { id: 'ollama', label: 'Ollama', url: OLLAMA_BASE_URL },
  { id: 'gpt', label: 'GPT (OpenAI)', url: 'https://api.openai.com/v1' },
  { id: 'claude', label: 'Claude (Anthropic)', url: 'https://api.anthropic.com/v1' },
  { id: 'custom', label: 'Custom', url: '' },
];

const API_PRESET_IDS = new Set<string>(API_PRESETS.map((preset) => preset.id));

export function presetForUrl(url: string): ApiPreset {
  const clean = trim(url).replace(/\/+$/, '').toLowerCase();
  if (clean === 'https://api.openai.com/v1' || clean === 'https://api.openai.com') return 'gpt';
  if (clean === 'https://api.anthropic.com/v1' || clean === 'https://api.anthropic.com') return 'claude';
  if (isOllamaBaseUrl(url)) return 'ollama';
  return 'custom';
}

interface SettingsState {
  apiBaseUrl: string;
  apiPreset: ApiPreset;
  /** Last URL typed in Custom mode, kept when switching presets. */
  customBaseUrl: string;
  apiKey: string;
  /** When false, requests are sent without an API key. Default on. */
  useApiKey: boolean;
  model: string;
  /** Model context window in tokens. Defaults to 260000. */
  contextSize: number;
  panel: AppPanel;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  language: Language;
  /** Check GitHub Releases for a new version on startup and every 6 hours. */
  autoUpdate: boolean;
  /** Deep thinking (model reasoning). Default on. */
  deepThinking: boolean;
  /** Last opened Settings tab. */
  settingsTab: string;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  setLanguage: (language: Language) => void;
  setAutoUpdate: (value: boolean) => void;
  setDeepThinking: (value: boolean) => void;
  setSettingsTab: (tab: string) => void;
  setApiBaseUrl: (value: string) => void;
  setApiPreset: (preset: ApiPreset) => void;
  setApiKey: (value: string) => void;
  setUseApiKey: (value: boolean) => void;
  setModel: (value: string) => void;
  setContextSize: (value: number) => void;
  showChat: () => void;
  showSettings: () => void;
  showWorkflows: () => void;
}

export const DEFAULT_CONTEXT_SIZE = 260000;

export function normalizeContextSize(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(trim(value)) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) return null;
  return n;
}

const SETTINGS_KEY = 'electron-agent-settings';

function localCopy(name: string): string | null {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}

function filled(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const state = (JSON.parse(raw) as { state?: Record<string, unknown> }).state ?? {};
    return Boolean(state.apiKey || state.apiBaseUrl || state.model);
  } catch {
    return false;
  }
}

/**
 * Settings are stored in userData/settings.json through the main process, so app updates and
 * localStorage resets cannot lose them. localStorage stays as a mirror. When settings.json does
 * not exist yet, the old localStorage copy is imported once. The overlay pill never writes.
 */
const settingsStorage: StateStorage = {
  getItem: async (name) => {
    const api = window.electronAPI?.settingsFile;
    const local = localCopy(name);
    if (!api) return local;
    let file: string | null = null;
    try {
      file = await api.load();
    } catch {
      return local;
    }
    if (file && (filled(file) || !filled(local))) return file;
    if (local && window.location.hash !== '#computer-indicator') void api.save(local).catch(() => undefined);
    return local ?? file;
  },
  setItem: async (name, value) => {
    if (window.location.hash === '#computer-indicator') return;
    try {
      localStorage.setItem(name, value);
    } catch {
      // localStorage is only a mirror.
    }
    try {
      await window.electronAPI?.settingsFile?.save(value);
    } catch {
      // keep the mirror
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      // ignore
    }
  },
};

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      apiBaseUrl: '',
      apiPreset: 'custom',
      customBaseUrl: '',
      apiKey: '',
      useApiKey: true,
      model: '',
      contextSize: DEFAULT_CONTEXT_SIZE,
      panel: 'chat',
      sidebarCollapsed: false,
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      language: 'en',
      autoUpdate: true,
      deepThinking: true,
      settingsTab: 'model',
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setSidebarWidth: (width: number) => set({ sidebarWidth: clampSidebarWidth(width) }),
      setLanguage: (language: Language) => set({ language: language === 'fa' ? 'fa' : 'en' }),
      setAutoUpdate: (value: boolean) => set({ autoUpdate: value !== false }),
      setDeepThinking: (value: boolean) => set({ deepThinking: value !== false }),
      setSettingsTab: (tab: string) => set({ settingsTab: tab }),
      setApiBaseUrl: (value: string) => set({ apiBaseUrl: trim(value), customBaseUrl: trim(value) }),
      setApiPreset: (preset: ApiPreset) =>
        set((state) => {
          const fixed = API_PRESETS.find((p) => p.id === preset)?.url ?? '';
          return {
            apiPreset: preset,
            apiBaseUrl: preset === 'custom' ? state.customBaseUrl : fixed,
            // Ollama usually needs no key; cloud GPT/Claude do. Custom keeps the current switch.
            useApiKey: preset === 'ollama' ? false : preset === 'custom' ? state.useApiKey : true,
          };
        }),
      setApiKey: (value: string) => set({ apiKey: value }),
      setUseApiKey: (value: boolean) => set({ useApiKey: value !== false }),
      setModel: (value: string) => set({ model: trim(value) }),
      setContextSize: (value: number) => set({ contextSize: normalizeContextSize(value) ?? DEFAULT_CONTEXT_SIZE }),
      showChat: () => set({ panel: 'chat' }),
      showSettings: () => set({ panel: 'settings' }),
      showWorkflows: () => set({ panel: 'workflows' }),
    }),
    {
      name: SETTINGS_KEY,
      storage: createJSONStorage(() => settingsStorage),
      version: 8,
      migrate: (persisted) => {
        const data = { ...(persisted as Record<string, unknown>) };
        // Keep every other field, including ones newer or older versions wrote.
        delete data.assistantName;
        delete data.theme;
        data.contextSize = normalizeContextSize(data.contextSize) ?? DEFAULT_CONTEXT_SIZE;
        if (typeof data.apiPreset !== 'string' || !API_PRESET_IDS.has(data.apiPreset)) {
          const url = typeof data.apiBaseUrl === 'string' ? data.apiBaseUrl : '';
          data.apiPreset = presetForUrl(url);
          data.customBaseUrl = data.apiPreset === 'custom' ? url : '';
        }
        data.sidebarWidth = clampSidebarWidth(data.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH);
        data.sidebarCollapsed = data.sidebarCollapsed === true;
        if (data.language !== 'fa') data.language = 'en';
        data.autoUpdate = data.autoUpdate !== false;
        data.deepThinking = data.deepThinking !== false;
        data.useApiKey = data.useApiKey !== false;
        if (typeof data.settingsTab !== 'string') data.settingsTab = 'model';
        return data;
      },
      partialize: (state) => ({
        apiBaseUrl: state.apiBaseUrl,
        apiPreset: state.apiPreset,
        customBaseUrl: state.customBaseUrl,
        apiKey: state.apiKey,
        useApiKey: state.useApiKey,
        model: state.model,
        contextSize: state.contextSize,
        sidebarCollapsed: state.sidebarCollapsed,
        sidebarWidth: state.sidebarWidth,
        language: state.language,
        autoUpdate: state.autoUpdate,
        deepThinking: state.deepThinking,
        settingsTab: state.settingsTab,
      }),
    },
  ),
);
