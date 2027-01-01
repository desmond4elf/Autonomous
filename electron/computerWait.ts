/** Poll until a condition is true or the deadline passes. Transient observation errors are retried. */
export async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>,
  intervalMs = 400,
  now: () => number = Date.now,
): Promise<{ found: boolean; elapsedMs: number; error?: string }> {
  const start = now();
  let error: string | undefined;
  while (true) {
    try {
      if (await check()) return { found: true, elapsedMs: now() - start };
      error = undefined;
    } catch (e) {
      if (e instanceof Error && e.message === 'Aborted') throw e;
      error = e instanceof Error ? e.message : String(e);
    }
    const elapsed = now() - start;
    if (elapsed >= timeoutMs) return { found: false, elapsedMs: elapsed, ...(error ? { error } : {}) };
    await sleep(Math.min(intervalMs, Math.max(1, timeoutMs - elapsed)));
  }
}
