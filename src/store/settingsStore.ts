import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { trim } from 'lodash-es';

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

export type ApiPreset = 'gpt' | 'claude' | 'custom';

export const API_PRESETS: { id: ApiPreset; label: string; url: string }[] = [
  { id: 'gpt', label: 'GPT (OpenAI)', url: 'https://api.openai.com/v1' },
  { id: 'claude', label: 'Claude (Anthropic)', url: 'https://api.anthropic.com/v1' },
  { id: 'custom', label: 'Custom', url: '' },
];

export function presetForUrl(url: string): ApiPreset {
  const clean = trim(url).replace(/\/+$/, '').toLowerCase();
  if (clean === 'https://api.openai.com/v1' || clean === 'https://api.openai.com') return 'gpt';
  if (clean === 'https://api.anthropic.com/v1' || clean === 'https://api.anthropic.com') return 'claude';
  return 'custom';
}

interface SettingsState {
  apiBaseUrl: string;
  apiPreset: ApiPreset;
  /** Last URL typed in Custom mode, kept when switching presets. */
  customBaseUrl: string;
  apiKey: string;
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
  /** Show computer-use tool rows and in-between text in the chat. Default off. */
  showComputerSteps: boolean;
  /** Last opened Settings tab. */
  settingsTab: string;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  setLanguage: (language: Language) => void;
  setAutoUpdate: (value: boolean) => void;
  setDeepThinking: (value: boolean) => void;
  setShowComputerSteps: (value: boolean) => void;
  setSettingsTab: (tab: string) => void;
  setApiBaseUrl: (value: string) => void;
  setApiPreset: (preset: ApiPreset) => void;
  setApiKey: (value: string) => void;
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

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      apiBaseUrl: '',
      apiPreset: 'custom',
      customBaseUrl: '',
      apiKey: '',
      model: '',
      contextSize: DEFAULT_CONTEXT_SIZE,
      panel: 'chat',
      sidebarCollapsed: false,
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      language: 'en',
      autoUpdate: true,
      deepThinking: true,
      showComputerSteps: false,
      settingsTab: 'model',
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setSidebarWidth: (width: number) => set({ sidebarWidth: clampSidebarWidth(width) }),
      setLanguage: (language: Language) => set({ language: language === 'fa' ? 'fa' : 'en' }),
      setAutoUpdate: (value: boolean) => set({ autoUpdate: value !== false }),
      setDeepThinking: (value: boolean) => set({ deepThinking: value !== false }),
      setShowComputerSteps: (value: boolean) => set({ showComputerSteps: value === true }),
      setSettingsTab: (tab: string) => set({ settingsTab: tab }),
      setApiBaseUrl: (value: string) => set({ apiBaseUrl: trim(value), customBaseUrl: trim(value) }),
      setApiPreset: (preset: ApiPreset) =>
        set((state) => {
          const fixed = API_PRESETS.find((p) => p.id === preset)?.url ?? '';
          return {
            apiPreset: preset,
            apiBaseUrl: preset === 'custom' ? state.customBaseUrl : fixed,
          };
        }),
      setApiKey: (value: string) => set({ apiKey: value }),
      setModel: (value: string) => set({ model: trim(value) }),
      setContextSize: (value: number) => set({ contextSize: normalizeContextSize(value) ?? DEFAULT_CONTEXT_SIZE }),
      showChat: () => set({ panel: 'chat' }),
      showSettings: () => set({ panel: 'settings' }),
      showWorkflows: () => set({ panel: 'workflows' }),
    }),
    {
      name: 'electron-agent-settings',
      version: 6,
      migrate: (persisted) => {
        const data = { ...(persisted as Record<string, unknown>) };
        delete data.assistantName;
        delete data.theme;
        data.contextSize = normalizeContextSize(data.contextSize) ?? DEFAULT_CONTEXT_SIZE;
        if (typeof data.apiPreset !== 'string') {
          const url = typeof data.apiBaseUrl === 'string' ? data.apiBaseUrl : '';
          data.apiPreset = presetForUrl(url);
          data.customBaseUrl = data.apiPreset === 'custom' ? url : '';
        }
        data.sidebarWidth = clampSidebarWidth(data.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH);
        data.sidebarCollapsed = data.sidebarCollapsed === true;
        if (data.language !== 'fa') data.language = 'en';
        data.autoUpdate = data.autoUpdate !== false;
        data.deepThinking = data.deepThinking !== false;
        if (typeof data.settingsTab !== 'string') data.settingsTab = 'model';
        return data;
      },
      partialize: (state) => ({
        apiBaseUrl: state.apiBaseUrl,
        apiPreset: state.apiPreset,
        customBaseUrl: state.customBaseUrl,
        apiKey: state.apiKey,
        model: state.model,
        contextSize: state.contextSize,
        sidebarCollapsed: state.sidebarCollapsed,
        sidebarWidth: state.sidebarWidth,
        language: state.language,
        autoUpdate: state.autoUpdate,
        deepThinking: state.deepThinking,
        showComputerSteps: state.showComputerSteps,
        settingsTab: state.settingsTab,
      }),
    },
  ),
);
