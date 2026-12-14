import { create } from 'zustand';

interface N8nState {
  /** A base URL and an API key are saved (the key itself never reaches the renderer). */
  configured: boolean;
  baseUrl: string;
  hasKey: boolean;
  secure: boolean;
  loaded: boolean;
  apply: (config: N8nConfig) => void;
  refresh: () => Promise<void>;
}

export const useN8n = create<N8nState>((set) => ({
  configured: false,
  baseUrl: '',
  hasKey: false,
  secure: true,
  loaded: false,
  apply: (config) => set({ ...config, configured: Boolean(config.baseUrl && config.hasKey), loaded: true }),
  refresh: async () => {
    const config = await window.electronAPI?.n8n?.getConfig();
    if (config) set({ ...config, configured: Boolean(config.baseUrl && config.hasKey), loaded: true });
  },
}));
