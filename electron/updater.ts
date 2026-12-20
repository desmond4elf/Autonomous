import { app, autoUpdater, BrowserWindow, ipcMain, net, shell } from 'electron';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UpdateMode, UpdateState } from './shared';

// Auto-update from GitHub Releases.
//  - Windows, Inno Setup install: download Autonomous-Setup-<version>.exe, then wait. It runs silently (/RELAUNCH=1) only after the user clicks Install.
//  - Windows, Squirrel install: Electron's autoUpdater against update.electronjs.org (reads the GitHub release).
//  - macOS and Linux: only tell the user about the new version and open the download in the browser.
// The release tag is v<package.json version>, so every release needs a bumped version.

const OWNER = 'desmond4elf';
const REPO = 'Autonomous';
const LATEST_URL = `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${OWNER}/${REPO}/releases`;
const GITHUB_PREFIX = `https://github.com/${OWNER}/${REPO}/`;
// AppId of installer/autonomous.iss (without the doubled opening brace). Inno stores its uninstall key under it.
const INNO_APP_ID = '{8F3C2A1E-6B7D-4E59-9A21-3C5D7E8F9B10}';
const STARTUP_DELAY_MS = 2_500;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

interface GhAsset {
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string | null;
}

interface GhRelease {
  tag_name: string;
  html_url: string;
  assets: GhAsset[];
}

interface Pending {
  version: string;
  releaseUrl: string;
  /** Installer or package to download (Inno), or to open in the browser (macOS, Linux). */
  asset: GhAsset | null;
}

let mode: UpdateMode = 'dev';
let autoCheck = true;
let state: UpdateState = {
  phase: 'idle',
  mode,
  currentVersion: '',
  latestVersion: null,
  progress: null,
  error: null,
  autoCheck,
};
let pending: Pending | null = null;
let installerPath: string | null = null;
let busy = false;
let startTimer: NodeJS.Timeout | null = null;
let intervalTimer: NodeJS.Timeout | null = null;
let squirrelWatchdog: NodeJS.Timeout | null = null;

// ---------- small helpers ----------

function setState(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch };
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:state', state);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function prefsFile(): string {
  return path.join(app.getPath('userData'), 'updates.json');
}

function readAutoCheck(): boolean {
  try {
    const data = JSON.parse(readFileSync(prefsFile(), 'utf8')) as { autoCheck?: unknown };
    return data.autoCheck !== false;
  } catch {
    return true;
  }
}

interface Version {
  core: number[];
  pre: string[];
}

function parseVersion(value: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(value.trim());
  if (!match) return null;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split('.') : [] };
}

/** Semver ordering: negative when a < b. A version without a pre-release tag is newer than one with it. */
function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  }
  if (!a.pre.length && !b.pre.length) return 0;
  if (!a.pre.length) return 1;
  if (!b.pre.length) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn) return -1;
    if (yn) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  return Boolean(a && b && compareVersions(a, b) > 0);
}

// ---------- install type ----------

function detectMode(): UpdateMode {
  if (!app.isPackaged) return 'dev';
  if (process.platform === 'win32') {
    // Squirrel keeps Update.exe next to the app-<version> folder; the Inno Setup install does not.
    return existsSync(path.resolve(path.dirname(process.execPath), '..', 'Update.exe')) ? 'squirrel' : 'inno';
  }
  return 'manual';
}

/** Handles the Squirrel.Windows install, update and uninstall launches. Returns true when the app should just exit. */
export function handleSquirrelStartup(): boolean {
  if (process.platform !== 'win32') return false;
  const arg = process.argv[1];
  if (!arg || !arg.startsWith('--squirrel-')) return false;
  const updateExe = path.resolve(path.dirname(process.execPath), '..', 'Update.exe');
  const exeName = path.basename(process.execPath);
  const run = (args: string[]): void => {
    try {
      spawnSync(updateExe, args, { windowsHide: true, timeout: 20_000 });
    } catch (error) {
      console.error('[updater] Update.exe failed', error);
    }
  };
  switch (arg) {
    case '--squirrel-install':
    case '--squirrel-updated':
      run(['--createShortcut', exeName]);
      return true;
    case '--squirrel-uninstall':
      run(['--removeShortcut', exeName]);
      return true;
    case '--squirrel-obsolete':
      return true;
    default:
      // --squirrel-firstrun: the app starts normally.
      return false;
  }
}

// ---------- GitHub ----------

function userAgent(): string {
  return `Autonomous/${app.getVersion()}`;
}

async function fetchLatestRelease(): Promise<GhRelease | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await net.fetch(LATEST_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': userAgent(),
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: controller.signal,
    });
    if (response.status === 404) return null; // no release published yet
    if (response.status === 403 || response.status === 429) throw new Error('GitHub rate limit reached, try again later.');
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const data = (await response.json()) as Partial<GhRelease>;
    if (typeof data.tag_name !== 'string' || typeof data.html_url !== 'string' || !Array.isArray(data.assets)) {
      throw new Error('Unexpected answer from GitHub.');
    }
    const assets = data.assets.filter(
      (a): a is GhAsset =>
        Boolean(a) && typeof a.name === 'string' && typeof a.size === 'number' && typeof a.browser_download_url === 'string',
    );
    return { tag_name: data.tag_name, html_url: data.html_url, assets };
  } finally {
    clearTimeout(timer);
  }
}

function readOsRelease(): string {
  try {
    return readFileSync('/etc/os-release', 'utf8').toLowerCase();
  } catch {
    return '';
  }
}

function linuxPackageKind(): 'deb' | 'rpm' | null {
  const osRelease = readOsRelease();
  if (existsSync('/etc/debian_version') || /debian|ubuntu/.test(osRelease)) return 'deb';
  if (existsSync('/etc/redhat-release') || existsSync('/etc/fedora-release') || /rhel|fedora|centos|suse/.test(osRelease)) return 'rpm';
  return null;
}

const ARCH_NAMES: Record<string, string[]> = {
  x64: ['amd64', 'x86_64', 'x64'],
  arm64: ['arm64', 'aarch64'],
  ia32: ['i386', 'i686', 'ia32'],
};

function pickAsset(release: GhRelease, version: string): GhAsset | null {
  const names = (ARCH_NAMES[process.arch] ?? [process.arch]).map((n) => n.toLowerCase());
  const byArch = (a: GhAsset): boolean => {
    const lower = a.name.toLowerCase();
    return names.some((n) => lower.includes(n));
  };
  if (mode === 'inno') {
    const legacy = `autonomous-setup-${version}.exe`;
    return (
      release.assets.find((a) => a.name.toLowerCase() === 'autonomous-windows-setup.exe') ??
      release.assets.find((a) => a.name.toLowerCase() === legacy) ??
      null
    );
  }
  if (process.platform === 'darwin') {
    return release.assets.find((a) => /\.dmg$/i.test(a.name) && byArch(a)) ?? null;
  }
  if (process.platform === 'linux') {
    const kind = linuxPackageKind();
    if (!kind) return null;
    return release.assets.find((a) => a.name.toLowerCase().endsWith(`.${kind}`) && byArch(a)) ?? null;
  }
  return null;
}

// ---------- Inno Setup download ----------

function updateDir(): string {
  return path.join(os.tmpdir(), 'autonomous-update');
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function expectedDigest(asset: GhAsset): string | null {
  const match = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '');
  return match ? match[1].toLowerCase() : null;
}

async function fileMatches(file: string, asset: GhAsset): Promise<boolean> {
  try {
    if (statSync(file).size !== asset.size) return false;
    const digest = expectedDigest(asset);
    return digest ? (await sha256(file)) === digest : true;
  } catch {
    return false;
  }
}

function writeChunk(stream: ReturnType<typeof createWriteStream>, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
}

async function downloadInstaller(asset: GhAsset): Promise<string> {
  if (!asset.browser_download_url.startsWith(GITHUB_PREFIX)) throw new Error('Unexpected download address.');
  const dir = updateDir();
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, path.basename(asset.name));
  // Drop leftovers from older versions or interrupted downloads.
  for (const name of readdirSync(dir)) {
    if (name !== path.basename(target)) rmSync(path.join(dir, name), { force: true });
  }
  if (await fileMatches(target, asset)) return target;

  const part = `${target}.part`;
  const controller = new AbortController();
  let stall: NodeJS.Timeout | null = null;
  const arm = (): void => {
    if (stall) clearTimeout(stall);
    stall = setTimeout(() => controller.abort(), 60_000);
  };
  arm();
  const out = createWriteStream(part);
  try {
    const response = await net.fetch(asset.browser_download_url, {
      headers: { 'User-Agent': userAgent(), Accept: 'application/octet-stream' },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw new Error(`Download failed (${response.status})`);
    const hash = createHash('sha256');
    const reader = response.body.getReader();
    let received = 0;
    let lastPercent = -1;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      received += value.byteLength;
      hash.update(value);
      await writeChunk(out, value);
      const percent = asset.size > 0 ? Math.min(100, Math.floor((received / asset.size) * 100)) : 0;
      if (percent !== lastPercent) {
        lastPercent = percent;
        setState({ progress: percent });
      }
    }
    await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())));
    if (received !== asset.size) throw new Error('The downloaded file has the wrong size.');
    const digest = expectedDigest(asset);
    if (digest && hash.digest('hex') !== digest) throw new Error('The downloaded file failed its checksum.');
    renameSync(part, target);
    return target;
  } catch (error) {
    out.destroy();
    rmSync(part, { force: true });
    throw error;
  } finally {
    if (stall) clearTimeout(stall);
  }
}

// ---------- checking ----------

async function checkGithub(): Promise<void> {
  const release = await fetchLatestRelease();
  const version = release ? release.tag_name.replace(/^v/i, '') : '';
  if (!release || !isNewer(version, app.getVersion())) {
    pending = null;
    setState({ phase: 'up-to-date', latestVersion: null, progress: null, error: null });
    return;
  }
  const asset = pickAsset(release, version);
  pending = { version, releaseUrl: release.html_url, asset };
  if (mode === 'inno' && asset) {
    setState({ phase: 'downloading', latestVersion: version, progress: 0, error: null });
    installerPath = await downloadInstaller(asset);
    setState({ phase: 'ready', progress: 100 });
    return;
  }
  // macOS, Linux, or an Inno release without its installer asset: the user downloads it from the browser.
  setState({ phase: 'available', latestVersion: version, progress: null, error: null });
}

export async function checkForUpdates(): Promise<UpdateState> {
  if (mode === 'dev') {
    console.log('[updater] development build: update check skipped.');
    return state;
  }
  if (busy || state.phase === 'ready' || state.phase === 'downloading') return state;
  if (mode === 'squirrel') {
    setState({ phase: 'checking', error: null });
    try {
      autoUpdater.checkForUpdates();
    } catch (error) {
      console.error('[updater] update check failed:', errorText(error));
      setState({ phase: 'error', error: errorText(error) });
      return state;
    }
    // Squirrel reports through events; do not stay on "checking" forever if none arrives.
    if (squirrelWatchdog) clearTimeout(squirrelWatchdog);
    squirrelWatchdog = setTimeout(() => {
      if (state.phase === 'checking') setState({ phase: 'error', error: 'The update check timed out.' });
    }, 90_000);
    return state;
  }
  busy = true;
  setState({ phase: 'checking', error: null });
  try {
    await checkGithub();
  } catch (error) {
    console.error('[updater] update check failed:', errorText(error));
    setState({ phase: 'error', error: errorText(error), progress: null });
  } finally {
    busy = false;
  }
  return state;
}

function wireSquirrel(): void {
  const feed = `https://update.electronjs.org/${OWNER}/${REPO}/win32-${process.arch}/${app.getVersion()}`;
  try {
    autoUpdater.setFeedURL({ url: feed });
  } catch (error) {
    setState({ phase: 'error', error: errorText(error) });
    return;
  }
  const clearWatchdog = (): void => {
    if (squirrelWatchdog) clearTimeout(squirrelWatchdog);
    squirrelWatchdog = null;
  };
  autoUpdater.on('update-available', () => {
    clearWatchdog();
    // Squirrel downloads on its own and reports no progress.
    setState({ phase: 'downloading', progress: null, error: null });
  });
  autoUpdater.on('update-not-available', () => {
    clearWatchdog();
    setState({ phase: 'up-to-date', latestVersion: null, progress: null, error: null });
  });
  autoUpdater.on('update-downloaded', (_event, _notes, releaseName) => {
    clearWatchdog();
    const version = typeof releaseName === 'string' && releaseName ? releaseName.replace(/^v/i, '') : state.latestVersion;
    setState({ phase: 'ready', latestVersion: version, progress: 100, error: null });
  });
  autoUpdater.on('error', (error) => {
    clearWatchdog();
    console.error('[updater] update failed:', errorText(error));
    setState({ phase: 'error', error: errorText(error), progress: null });
  });
}

// ---------- actions ----------

function regKeyExists(hive: 'HKCU' | 'HKLM'): Promise<boolean> {
  const key = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${INNO_APP_ID}_is1`;
  return new Promise((resolve) => {
    execFile('reg', ['query', key], { windowsHide: true, timeout: 5000 }, (error) => resolve(!error));
  });
}

/** Keeps the update in the same install mode as the existing install, so Setup does not ask or switch scope. */
async function installScopeFlag(): Promise<string> {
  if (await regKeyExists('HKCU')) return '/CURRENTUSER';
  if (await regKeyExists('HKLM')) return '/ALLUSERS';
  const local = process.env.LOCALAPPDATA;
  return local && process.execPath.toLowerCase().startsWith(local.toLowerCase()) ? '/CURRENTUSER' : '/ALLUSERS';
}

async function startInnoInstaller(file: string): Promise<void> {
  // /RELAUNCH=1 is read by the [Run] entry in installer/autonomous.iss to start the app again after a silent install.
  const args = ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS', '/RELAUNCH=1', await installScopeFlag()];
  const started = (child: ReturnType<typeof spawn>): Promise<void> =>
    new Promise((resolve, reject) => {
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
      child.once('error', reject);
    });
  try {
    await started(spawn(file, args, { detached: true, stdio: 'ignore' }));
  } catch {
    // Setup may need elevation that a plain spawn cannot request; let ShellExecute ask for it.
    const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
    const command = `Start-Process -FilePath ${quote(file)} -ArgumentList ${quote(args.join(' '))}`;
    await started(
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }),
    );
  }
}

let beforeInstall: (() => void) | null = null;

/** Lets main.ts destroy the overlay before the installer or quitAndInstall closes the app. */
export function setBeforeUpdateInstall(fn: () => void): void {
  beforeInstall = fn;
}

export async function installUpdate(): Promise<{ ok: boolean; error?: string }> {
  if (state.phase !== 'ready') return { ok: false, error: 'No update is ready.' };
  try {
    beforeInstall?.();
    if (mode === 'squirrel') {
      autoUpdater.quitAndInstall();
      return { ok: true };
    }
    if (mode === 'inno' && installerPath && existsSync(installerPath)) {
      await startInnoInstaller(installerPath);
      app.quit();
      return { ok: true };
    }
    return { ok: false, error: 'The update file is missing. Check again.' };
  } catch (error) {
    const message = errorText(error);
    setState({ phase: 'error', error: message });
    return { ok: false, error: message };
  }
}

/** Opens the new version's download (or the release page) in the browser. */
export async function openRelease(): Promise<boolean> {
  const asset = pending?.asset?.browser_download_url;
  const page = pending?.releaseUrl;
  const url = asset && asset.startsWith(GITHUB_PREFIX) ? asset : page && page.startsWith(GITHUB_PREFIX) ? page : RELEASES_PAGE;
  try {
    await shell.openExternal(url);
    return true;
  } catch {
    return false;
  }
}

function schedule(): void {
  if (startTimer) clearTimeout(startTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  startTimer = null;
  intervalTimer = null;
  if (mode === 'dev') {
    console.log('[updater] development build: automatic update checks are skipped.');
    return;
  }
  if (!autoCheck) {
    console.log('[updater] automatic update checks are turned off.');
    return;
  }
  console.log('[updater] automatic update check scheduled ' + STARTUP_DELAY_MS + ' ms after startup, then every 6 hours.');
  startTimer = setTimeout(() => void checkForUpdates(), STARTUP_DELAY_MS);
  intervalTimer = setInterval(() => void checkForUpdates(), CHECK_INTERVAL_MS);
}

function setAutoCheck(value: unknown): boolean {
  const next = value !== false;
  if (next === autoCheck) return autoCheck;
  autoCheck = next;
  try {
    writeFileSync(prefsFile(), JSON.stringify({ autoCheck }), 'utf8');
  } catch (error) {
    console.error('[updater] could not save the preference', error);
  }
  setState({ autoCheck });
  schedule();
  return autoCheck;
}

export function registerUpdaterIpc(): void {
  ipcMain.handle('update:state', () => state);
  ipcMain.handle('update:check', () => checkForUpdates());
  ipcMain.handle('update:install', () => installUpdate());
  ipcMain.handle('update:open', () => openRelease());
  ipcMain.handle('update:set-auto', (_event, value: unknown) => setAutoCheck(value));
}

/** Call once the app is ready. Does nothing in development or for an unpackaged app. */
export function initUpdater(): void {
  mode = detectMode();
  autoCheck = readAutoCheck();
  state = { ...state, mode, currentVersion: app.getVersion(), autoCheck };
  console.log('[updater] mode: ' + mode + ', version ' + app.getVersion());
  if (mode === 'dev') {
    console.log('[updater] development build (yarn start): automatic updates are disabled.');
    return;
  }
  if (mode === 'squirrel') wireSquirrel();
  schedule();
}
