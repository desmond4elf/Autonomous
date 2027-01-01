import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const { OverlayVisibility } = await import('../electron/overlayVisibility.ts');
  const changes: boolean[] = [];
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const overlay = new OverlayVisibility((visible) => changes.push(visible), 60);

  // Auto mode starts hidden.
  overlay.setEnabled(true);
  assert.deepEqual(changes, []);
  overlay.beginRestore()();
  assert.deepEqual(changes, []);

  // A fallback shows the pill; another action during the grace period keeps it visible.
  const first = overlay.begin();
  await wait(80);
  assert.deepEqual(changes, [true]);
  first();
  await wait(35);
  const second = overlay.begin();
  await wait(80);
  assert.deepEqual(changes, [true]);
  const nested = overlay.begin();
  second();
  await wait(80);
  assert.deepEqual(changes, [true]);
  nested();
  nested();
  await wait(30);
  assert.deepEqual(changes, [true]);
  await wait(60);
  assert.deepEqual(changes, [true, false]);

  // Linux / Real cursor mode stays visible until computer use stops.
  overlay.setAlways(true);
  assert.deepEqual(changes, [true, false, true]);
  const stale = overlay.begin();
  overlay.setEnabled(false);
  assert.deepEqual(changes, [true, false, true, false]);

  // A late completion from a stopped session cannot reopen the pill.
  overlay.setAlways(false);
  overlay.setEnabled(true);
  stale();
  await wait(80);
  assert.deepEqual(changes, [true, false, true, false]);
  overlay.setEnabled(false);

  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  };
  (globalThis as any).localStorage = storage;
  (globalThis as any).window = { location: { hash: '' }, localStorage: storage };

  const load = async (state: Record<string, unknown>, version = 9) => {
    memory.set('electron-agent-settings', JSON.stringify({ state, version }));
    await useSettings.persist.rehydrate();
    return useSettings.getState();
  };
  const { useSettings } = await import('../src/store/settingsStore.ts');
  await wait(10);

  let settings = await load({});
  assert.equal(settings.inputMode, useSettings.getInitialState().inputMode);
  for (const version of [8, 9]) {
    settings = await load({ model: 'main-model', groundingModel: 'ui-tars', groundingUseMain: false, groundingBaseUrl: 'http://localhost:8000/v1', groundingApiKey: 'separate' }, version);
    assert.equal(settings.model, 'main-model');
    for (const key of ['groundingModel', 'groundingUseMain', 'groundingBaseUrl', 'groundingApiKey']) assert.equal(key in settings, false, key);
  }
  settings.setInputMode('real');
  settings.setSettingsTab('integrations');
  await wait(10);
  const saved = JSON.parse(memory.get('electron-agent-settings')!);
  assert.equal(saved.state.inputMode, 'real');
  assert.equal('groundingModel' in saved.state, false);
  settings = await load(saved.state, saved.version);
  assert.equal(settings.inputMode, 'real');
  assert.equal(settings.settingsTab, 'integrations');

  console.log('overlay/settings tests passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
