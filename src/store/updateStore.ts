import { create } from 'zustand';
import type { UpdateState } from '../../electron/shared';

interface UpdatesStore {
  state: UpdateState | null;
  /** Reads the current state and subscribes to changes from the main process (once). */
  init: () => void;
}

let started = false;

export const useUpdates = create<UpdatesStore>()((set) => ({
  state: null,
  init: () => {
    if (started) return;
    const api = window.electronAPI?.updates;
    if (!api) return;
    started = true;
    api.onState((next) => set({ state: next }));
    void api
      .getState()
      .then((next) => set({ state: next }))
      .catch(() => undefined);
  },
}));
