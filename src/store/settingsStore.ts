import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import { trim } from 'lodash-es';

export type AppPanel = 'chat' | 'settings';

export type Language = 'en';

export const SIDEBAR_RAIL_WIDTH = 56;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 480;
export const SIDEBAR_DEFAULT_WIDTH = 288;

export function clampSidebarWidth(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, n)));
}

export type ApiPreset = 'gpt' | 'claude' | 'gemini' | 'custom';

export const API_PRESETS: { id: ApiPreset; label: string; url: string }[] = [
  { id: 'gpt', label: 'GPT (OpenAI)', url: 'https://api.openai.com/v1' },
  { id: 'claude', label: 'Claude (Anthropic)', url: 'https://api.anthropic.com/v1' },
  { id: 'gemini', label: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai/' },
  { id: 'custom', label: 'Custom', url: '' },
];

const API_PRESET_IDS = new Set<string>(API_PRESETS.map((preset) => preset.id));

export function presetForUrl(url: string): ApiPreset {
  const clean = trim(url).replace(/\/+$/, '').toLowerCase();
  if (clean === 'https://api.openai.com/v1' || clean === 'https://api.openai.com') return 'gpt';
  if (clean === 'https://api.anthropic.com/v1' || clean === 'https://api.anthropic.com') return 'claude';
  if (clean.startsWith('https://generativelanguage.googleapis.com/v1beta/openai')) return 'gemini';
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
  /** Computer input mode: auto tries background input first. */
  inputMode: 'auto' | 'background' | 'real';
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
  setInputMode: (value: 'auto' | 'background' | 'real') => void;
  showChat: () => void;
  showSettings: () => void;
}

export const DEFAULT_CONTEXT_SIZE = 260000;

export function normalizeContextSize(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(trim(value)) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) return null;
  return n;
}

const SETTINGS_KEY = 'electron-agent-settings';

let mirrorRevision = 0;

function withoutApiKey(value: string): string {
  try {
    const data = JSON.parse(value) as { state?: Record<string, unknown> };
    if (data && data.state && typeof data.state === 'object') {
      delete data.state.apiKey;
      delete data.state.apiKeyEncrypted;
      return JSON.stringify(data);
    }
  } catch {
    // Leave invalid content unchanged.
  }
  return value;
}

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
    if (file && (filled(file) || !filled(local))) {
      if (local && window.location.hash !== '#computer-indicator') {
        try { localStorage.setItem(name, withoutApiKey(local)); } catch { /* mirror only */ }
      }
      return file;
    }
    if (local && window.location.hash !== '#computer-indicator') void api.save(local).catch(() => undefined);
    return local ?? file;
  },
  setItem: async (name, value) => {
    if (window.location.hash === '#computer-indicator') return;
    const api = window.electronAPI?.settingsFile;
    const mirror = (content: string) => {
      try {
        localStorage.setItem(name, content);
      } catch {
        // localStorage is only a mirror.
      }
    };
    if (!api) {
      mirror(value);
      return;
    }
    const revision = ++mirrorRevision;
    // Preserve the previous securely saved mirror until the file write finishes.
    // If there is none yet, keep the value temporarily so a failed first save cannot lose it.
    if (localCopy(name) === null) mirror(value);
    let saved = false;
    try {
      saved = await api.save(value);
    } catch {
      // keep the mirror
    }
    if (revision !== mirrorRevision) return;
    mirror(saved ? withoutApiKey(value) : value);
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
      inputMode: 'auto',
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setSidebarWidth: (width: number) => set({ sidebarWidth: clampSidebarWidth(width) }),
      setLanguage: (language: Language) => set({ language: 'en' }),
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
            // Cloud GPT/Claude/Gemini need a key. Custom keeps the current switch.
            useApiKey: preset === 'custom' ? state.useApiKey : true,
          };
        }),
      setApiKey: (value: string) => set({ apiKey: value }),
      setUseApiKey: (value: boolean) => set({ useApiKey: value !== false }),
      setModel: (value: string) => set({ model: trim(value) }),
      setContextSize: (value: number) => set({ contextSize: normalizeContextSize(value) ?? DEFAULT_CONTEXT_SIZE }),
      setInputMode: (value) => {
        const inputMode = value === 'background' || value === 'real' ? value : 'auto';
        set({ inputMode });
        void window.electronAPI?.computerUse?.setInputMode?.(inputMode).catch(() => undefined);
      },
      showChat: () => set({ panel: 'chat' }),
      showSettings: () => set({ panel: 'settings' }),
    }),
    {
      name: SETTINGS_KEY,
      storage: createJSONStorage(() => settingsStorage),
      version: 10,
      migrate: (persisted) => {
        const data = { ...(persisted as Record<string, unknown>) };
        // Keep every other field, including ones newer or older versions wrote.
        delete data.assistantName;
        delete data.theme;
        data.contextSize = normalizeContextSize(data.contextSize) ?? DEFAULT_CONTEXT_SIZE;
        // The Ollama preset was removed; keep its URL, key and model under Custom.
        if (data.apiPreset === 'ollama') {
          data.apiPreset = 'custom';
          if (typeof data.apiBaseUrl === 'string') data.customBaseUrl = data.apiBaseUrl;
        }
        if (typeof data.apiPreset !== 'string' || !API_PRESET_IDS.has(data.apiPreset)) {
          const url = typeof data.apiBaseUrl === 'string' ? data.apiBaseUrl : '';
          data.apiPreset = presetForUrl(url);
          data.customBaseUrl = data.apiPreset === 'custom' ? url : '';
        }
        data.sidebarWidth = clampSidebarWidth(data.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH);
        data.sidebarCollapsed = data.sidebarCollapsed === true;
        // Persian UI was removed; any saved language falls back to English.
        data.language = 'en';
        data.autoUpdate = data.autoUpdate !== false;
        data.deepThinking = data.deepThinking !== false;
        data.useApiKey = data.useApiKey !== false;
        if (typeof data.settingsTab !== 'string') data.settingsTab = 'model';
        // Ignore settings fields that were removed in this version.
        delete data.groundingModel;
        delete data.groundingUseMain;
        delete data.groundingBaseUrl;
        delete data.groundingApiKey;
        return data;
      },
      merge: (persisted, current) => {
        const data = { ...((persisted ?? {}) as Record<string, unknown>) };
        // Saved by this version before the preset change, so migrate never runs for it.
        if (data.apiPreset === 'ollama') {
          data.apiPreset = 'custom';
          if (typeof data.apiBaseUrl === 'string') data.customBaseUrl = data.apiBaseUrl;
        }
        if ('language' in data) data.language = 'en';
        // Ignore settings fields that were removed in this version.
        delete data.groundingModel;
        delete data.groundingUseMain;
        delete data.groundingBaseUrl;
        delete data.groundingApiKey;
        return { ...current, ...data } as typeof current;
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
        inputMode: state.inputMode,
      }),
    },
  ),
);
