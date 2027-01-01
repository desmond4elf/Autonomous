import { create } from 'zustand';
import { normalizeContextSize, useSettings } from '@/store/settingsStore';
import { FALLBACK_CONTEXT_SIZE, knownModelContext } from '@/lib/knownModelContext';

interface DetectedContext {
  key: string;
  context: number | null;
  loading: boolean;
}

export const useDetectedModelContext = create<DetectedContext>(() => ({ key: '', context: null, loading: false }));
let appliedKey: string | null = null;

export function getConnectionContextKey(): string {
  return connectionKey();
}

let sequence = 0;
let pending: { key: string; promise: Promise<void> } | null = null;
let syncedKey: string | null = null;
let scheduled: ReturnType<typeof setTimeout> | undefined;

function connection() {
  const s = useSettings.getState();
  const useApiKey = s.useApiKey !== false;
  return {
    url: s.apiBaseUrl.trim(),
    apiKey: useApiKey ? s.apiKey.trim() : '',
    useApiKey,
    model: s.model.trim(),
  };
}

function connectionKey(): string {
  return JSON.stringify(connection());
}

function applyContext(key: string, context: number | null): void {
  const previous = useDetectedModelContext.getState();
  const normalized = context ? normalizeContextSize(Math.floor(context)) : null;
  const target = normalized ?? FALLBACK_CONTEXT_SIZE;
  const sameFallback = !normalized && appliedKey === key && previous.key === key && previous.context === null;
  useDetectedModelContext.setState({ key, context: normalized, loading: false });
  appliedKey = key;
  if (!sameFallback && target !== useSettings.getState().contextSize) {
    useSettings.getState().setContextSize(target);
  }
}

/** Ask the current server for the current model's context and save it. */
export function refreshModelContext(fallback: number | null = null): Promise<void> {
  const c = connection();
  const key = JSON.stringify(c);
  syncedKey = key;
  const api = window.electronAPI;
  if (!c.url || !c.model || typeof api?.modelContext !== 'function') {
    sequence += 1;
    pending = null;
    if (c.model) applyContext(key, fallback || knownModelContext(c.model));
    else useDetectedModelContext.setState({ key, context: null, loading: false });
    return Promise.resolve();
  }
  if (pending?.key === key) return pending.promise;
  const id = ++sequence;
  const previous = useDetectedModelContext.getState();
  useDetectedModelContext.setState({
    key,
    context: previous.key === key ? previous.context : null,
    loading: true,
  });
  let invalidated = false;
  let connectionChanged = false;
  const unsubscribe = useSettings.subscribe((state, previous) => {
    if (connectionKey() !== key) {
      invalidated = true;
      connectionChanged = true;
    } else if (state.contextSize !== previous.contextSize) invalidated = true;
  });
  const promise = (async () => {
    let context: number | null = null;
    try {
      const result = await api.modelContext?.(c.url, c.apiKey, c.model, c.useApiKey);
      context = result?.context ?? null;
    } catch {
      context = null;
    } finally {
      unsubscribe();
    }
    if (id !== sequence) return;
    pending = null;
    if (connectionKey() !== key || connectionChanged) return;
    const detected = context || fallback || knownModelContext(c.model);
    if (invalidated) {
      // Preserve a value the user entered while the lookup was running.
      useDetectedModelContext.setState({ key, context: detected ? normalizeContextSize(Math.floor(detected)) : null, loading: false });
      appliedKey = key;
      return;
    }
    applyContext(key, detected);
  })();
  pending = { key, promise };
  return promise;
}

/** Keep the saved context in sync without requiring the user to open the model dropdown. */
export function startModelContextSync(): () => void {
  let stopped = false;
  let active = false;
  let lastKey = '';

  const changed = (immediate: boolean) => {
    const key = connectionKey();
    if (key === lastKey) return;
    lastKey = key;
    if (scheduled) clearTimeout(scheduled);
    scheduled = undefined;
    if (immediate) {
      void refreshModelContext();
    } else {
      scheduled = setTimeout(() => {
        scheduled = undefined;
        if (!stopped) void refreshModelContext();
      }, 600);
    }
  };

  const begin = () => {
    if (stopped || active) return;
    active = true;
    changed(true);
  };
  const unsubscribeHydration = useSettings.persist.onFinishHydration(begin);
  const unsubscribe = useSettings.subscribe(() => {
    if (active) changed(false);
  });
  if (useSettings.persist.hasHydrated()) begin();
  return () => {
    stopped = true;
    if (scheduled) clearTimeout(scheduled);
    scheduled = undefined;
    unsubscribeHydration();
    unsubscribe();
  };
}

/** Before a chat starts, wait briefly for a context lookup that is still pending. */
export async function settleModelContext(): Promise<void> {
  const key = connectionKey();
  let task: Promise<void> | null = null;
  if (scheduled) {
    clearTimeout(scheduled);
    scheduled = undefined;
    task = refreshModelContext();
  } else if (pending?.key === key) {
    task = pending.promise;
  }
  if (!task) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      task,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
