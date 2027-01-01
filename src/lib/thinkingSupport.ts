import { useEffect, useState } from 'react';
import { useSettings } from '@/store/settingsStore';
import { thinkingOffSupported } from '../../electron/shared';

/** False when turning Deep thinking off cannot change this model, or the provider rejected it earlier. */
export function useThinkingOffSupported(): boolean {
  const baseUrl = useSettings((state) => state.apiBaseUrl);
  const model = useSettings((state) => state.model);
  const [rejected, setRejected] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = () => {
      void window.electronAPI?.thinkingOffRejected?.(baseUrl, model).then((value) => {
        if (alive) setRejected(value === true);
      }).catch(() => undefined);
    };
    check();
    const timer = window.setInterval(check, 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [baseUrl, model]);
  return thinkingOffSupported(baseUrl, model) && !rejected;
}
