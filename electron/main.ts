import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, screen, shell } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  captureScreen,
  clickMouse,
  computerUseStatus,
  computerUseSupported,
  isComputerUseActive,
  isComputerUsePaused,
  isModelDesktopActionActive,
  moveMouse,
  setComputerUsePaused,
  setComputerActionListener,
  startComputerUse,
  stopComputerUse,
  typeText,
} from './computerUse';
import { listModels, modelContext } from './listModels';
import { completeChat } from './chatCompletion';
import { abortAllRuns, abortChatRun, abortComputerRuns, hasActiveRuns, resolveToolApproval, setRunActivityListener, setRunPermission, startChatRun, steerChatRun } from './chatRunner';
import { getN8nConfig, n8nCall, saveN8nConfig } from './n8n';
import {
  connectEnabledMcpServers,
  deleteMcpServer,
  importMcpJson,
  initMcp,
  listMcpServers,
  reconnectMcpServer,
  saveMcpServer,
  setMcpHost,
  shutdownMcp,
  toggleMcpServer,
} from './mcpClient';
import { getLanguage, mt, setLanguage } from './language';
import { handleSquirrelStartup, initUpdater, registerUpdaterIpc, setBeforeUpdateInstall } from './updater';
import { registerSettingsFileIpc } from './settingsFile';
import { closeDb, databaseFile, deleteChat, initDb, loadChats, saveChat } from './db';
import {
  destroyAgentTerminal,
  setAgentTerminalHost,
  terminalClear,
  terminalInterrupt,
  terminalRestart,
  terminalSetCwd,
  terminalSnapshot,
  terminalWrite,
} from './agentTerminal';
import { markTerminalRendererReady, setTerminalPanelHost } from './agentTerminalPanel';
import { agentBrowserStatus, destroyAgentBrowser, handleToolbarAction, setAgentBrowserBounds, setAgentBrowserHost } from './agentBrowser';

// Squirrel.Windows launches the app with --squirrel-* arguments while installing, updating and uninstalling.
const squirrelExit = handleSquirrelStartup();
if (squirrelExit) app.quit();

// One running copy only. A second launch focuses the existing window and exits.
const gotSingleInstanceLock = squirrelExit ? false : app.requestSingleInstanceLock();
if (!squirrelExit && !gotSingleInstanceLock) app.quit();

let mainWindow: BrowserWindow | null = null;
let indicatorWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;
let splashShownAt = 0;
// Minimum time the splash stays visible (ms). Easy to tweak.
const SPLASH_MIN_MS = 2500;
// Smooth fade-out of the splash as the main window appears (ms).
const SPLASH_FADE_MS = 300;

nativeTheme.themeSource = 'dark';
app.commandLine.appendSwitch('disable-http-cache');
// Linux: transparent windows need an ARGB visual; without a compositor the window falls back to opaque.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-transparent-visuals');
}

if (process.platform === 'win32') {
  app.setAppUserModelId('app.autonomous.desktop');
}

function windowIcon() {
  const candidates = [
    path.join(process.cwd(), 'src', 'assets', 'icon-256.png'),
    path.join(app.getAppPath(), 'src', 'assets', 'icon-256.png'),
    path.join(process.resourcesPath, 'icon-256.png'),
  ];

  for (const file of candidates) {
    const image = nativeImage.createFromPath(file);
    if (!image.isEmpty()) return image;
  }

  return undefined;
}

function loadApp(win: BrowserWindow, hash = ''): void {
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    const url = hash ? `${MAIN_WINDOW_VITE_DEV_SERVER_URL}${hash}` : MAIN_WINDOW_VITE_DEV_SERVER_URL;
    void win.loadURL(url);
    return;
  }

  void win.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`), {
    hash: hash.replace(/^#/, ''),
  });
}

function focusMainWindow(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.moveTop();
  win.focus();
}

function placeWindow(win: BrowserWindow): void {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.max(640, Math.min(960, Math.floor(area.width * 0.85)));
  const height = Math.max(480, Math.min(720, Math.floor(area.height * 0.85)));
  const x = Math.round(area.x + (area.width - width) / 2);
  const y = Math.round(area.y + (area.height - height) / 2);

  if (win.isMinimized()) win.restore();
  win.setBounds({ x, y, width, height });
  win.show();
  win.moveTop();
  win.focus();
}

function broadcastComputerUse(active: boolean): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('computer-use:changed', active);
  }
}

function broadcastComputerPaused(paused: boolean): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('computer-use:paused', paused);
  }
}

/**
 * While a chat run drives the computer, the main window is minimized instead of closed, so a
 * close request (Alt+F4, the close button, a click on our own window) never kills the run.
 */
let minimizedByRun = false;
let quitting = false;
/** True when the user closed the window or the updater is quitting. Model actions cannot set this. */
let userRequestedClose = false;

function minimizeForRun(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  minimizedByRun = true;
  win.minimize();
}

function restoreAfterRun(): void {
  if (!minimizedByRun) return;
  minimizedByRun = false;
  const win = mainWindow;
  if (win && !win.isDestroyed() && win.isMinimized()) win.restore();
}

function closeIndicator(): void {
  const win = indicatorWindow;
  indicatorWindow = null;
  // destroy(), not close(): the overlay must disappear at once and never keep the process alive.
  if (win && !win.isDestroyed()) win.destroy();
}

// Compact floating pill shown while Computer use is on. The transparent padding around the pill
// holds its CSS shadow, so the window is exactly the pill plus that padding.
const OVERLAY_WIDTH = 282;
const OVERLAY_HEIGHT = 50;
let overlaySaveTimer: NodeJS.Timeout | null = null;

function computerUsePrefFile(): string {
  return path.join(app.getPath('userData'), 'computer-use.json');
}

/** Computer use never starts with the app. The user turns it on for this session only. */
function saveComputerUseWanted(enabled: boolean): void {
  try {
    writeFileSync(computerUsePrefFile(), JSON.stringify({ enabled }), 'utf8');
  } catch {
    // preference is a convenience only
  }
}

function overlayFile(): string {
  return path.join(app.getPath('userData'), 'overlay.json');
}

function loadOverlayPosition(): { x: number; y: number } | null {
  try {
    const data = JSON.parse(readFileSync(overlayFile(), 'utf8')) as { x?: unknown; y?: unknown };
    if (typeof data.x === 'number' && typeof data.y === 'number' && Number.isFinite(data.x) && Number.isFinite(data.y)) {
      return { x: Math.round(data.x), y: Math.round(data.y) };
    }
  } catch {
    // first run or unreadable file
  }
  return null;
}

/** Keeps the whole overlay on a visible display (a saved spot may belong to a monitor that is gone). */
function clampOverlay(x: number, y: number): { x: number; y: number } {
  const area = screen.getDisplayMatching({ x, y, width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT }).workArea;
  return {
    x: Math.min(Math.max(x, area.x), area.x + area.width - OVERLAY_WIDTH),
    y: Math.min(Math.max(y, area.y), area.y + area.height - OVERLAY_HEIGHT),
  };
}

function saveOverlayPosition(win: BrowserWindow): void {
  if (overlaySaveTimer) clearTimeout(overlaySaveTimer);
  overlaySaveTimer = setTimeout(() => {
    overlaySaveTimer = null;
    if (win.isDestroyed()) return;
    const { x, y } = win.getBounds();
    try {
      writeFileSync(overlayFile(), JSON.stringify({ x, y }), 'utf8');
    } catch {
      // position is a convenience only
    }
  }, 300);
}


/**
 * Windows paints a white inactive frame behind a transparent frameless window when focus moves
 * away. Re-apply transparency and nudge the position by 1px (not a resize) so DWM recomposites.
 */
function settleOverlayFrame(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  win.setBackgroundColor('#00000000');
  win.setHasShadow(false);
  win.setAlwaysOnTop(true, 'screen-saver');
  const { x, y } = win.getBounds();
  win.setBounds({ x: x + 1, y, width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT });
  win.setBounds({ x, y, width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT });
  win.webContents.invalidate();
}

function settleIndicator(): void {
  const win = indicatorWindow;
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  settleOverlayFrame(win);
}

function openIndicator(): void {
  if (indicatorWindow && !indicatorWindow.isDestroyed()) {
    indicatorWindow.showInactive();
    return;
  }

  const primary = screen.getPrimaryDisplay().workArea;
  const start = clampOverlay(
    ...((): [number, number] => {
      const saved = loadOverlayPosition();
      return saved ? [saved.x, saved.y] : [Math.round(primary.x + (primary.width - OVERLAY_WIDTH) / 2), primary.y + 12];
    })(),
  );

  const win = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    x: start.x,
    y: start.y,
    useContentSize: true,
    show: false,
    // Frameless and fully transparent: no title bar, no window background, no OS shadow or border.
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    ...(process.platform === 'win32' ? { backgroundMaterial: 'none' as const } : {}),
    title: '',
    alwaysOnTop: true,
    // resizable:false makes Windows paint a white caption strip on a transparent frameless window
    // whenever it loses focus. Keep it resizable and pin the size instead.
    resizable: true,
    minWidth: OVERLAY_WIDTH,
    maxWidth: OVERLAY_WIDTH,
    minHeight: OVERLAY_HEIGHT,
    maxHeight: OVERLAY_HEIGHT,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // Do not set titleBarStyle: on Windows that still reserves a caption strip, which turns into
    // the white bar behind the pill when the overlay loses focus.
    // Windows: a toolbar window has no caption, no taskbar button and is never activated.
    ...(process.platform === 'win32' ? { type: 'toolbar' as const, roundedCorners: false } : {}),
    // Windows: WS_EX_NOACTIVATE. The pill never activates, so it never gets the inactive
    // non-client frame that Windows paints as a white strip behind it when the desktop is
    // clicked. Clicks on its button and the pointer-based drag still reach the page.
    ...(process.platform === 'win32' ? { focusable: false } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  indicatorWindow = win;
  win.setTitle('');
  // The page's <title> must never become the native caption text.
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    if (!win.isDestroyed()) win.setTitle('');
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  // Keep the pill out of computer-use screenshots so the model never sees (or clicks) it.
  win.setContentProtection(true);
  if (process.platform !== 'win32') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    win.showInactive();
    settleOverlayFrame(win);
    // Repeat shortly after the first paint, in case Windows draws the frame late.
    setTimeout(() => settleOverlayFrame(win), 250);
  });
  win.webContents.once('did-finish-load', () => {
    if (!win.isDestroyed() && win.isVisible()) settleOverlayFrame(win);
  });
  win.on('will-resize', (event) => event.preventDefault());
  win.on('blur', () => {
    if (win.isDestroyed()) return;
    settleOverlayFrame(win);
    // Recreate the layered surface: Windows can leave an opaque white caption behind the pill.
    win.hide();
    win.showInactive();
    settleOverlayFrame(win);
    setTimeout(() => {
      if (!win.isDestroyed() && win.isVisible()) settleOverlayFrame(win);
    }, 80);
  });
  win.on('focus', () => {
    if (!win.isDestroyed()) settleOverlayFrame(win);
  });
  win.on('show', () => {
    if (!win.isDestroyed()) settleOverlayFrame(win);
  });
  win.on('move', () => saveOverlayPosition(win));
  loadApp(win, '#computer-indicator');
  win.on('closed', () => {
    if (indicatorWindow === win) indicatorWindow = null;
    if (!isComputerUseActive()) return;
    stopComputerUse();
    broadcastComputerUse(false);
  });
}

/** Re-checks the overlay position after monitors are added, removed or rescaled. */
function keepOverlayVisible(): void {
  const win = indicatorWindow;
  if (!win || win.isDestroyed()) return;
  const { x, y } = win.getBounds();
  const next = clampOverlay(x, y);
  if (next.x !== x || next.y !== y) win.setPosition(next.x, next.y);
}



function loadSplash(win: BrowserWindow): void {
  if (SPLASH_WINDOW_VITE_DEV_SERVER_URL) {
    const base = SPLASH_WINDOW_VITE_DEV_SERVER_URL;
    void win.loadURL(`${base}${base.includes('?') ? '&' : '?'}lang=${getLanguage()}`);
    return;
  }
  void win.loadFile(path.join(__dirname, `../renderer/${SPLASH_WINDOW_VITE_NAME}/index.html`), {
    query: { lang: getLanguage() },
  });
}

function openSplash(): void {
  const icon = windowIcon();
  splashWindow = new BrowserWindow({
    width: 380,
    height: 380,
    frame: false,
    transparent: true,
    hasShadow: false,
    focusable: false,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    center: true,
    title: 'Autonomous',
    backgroundColor: '#00000000',
    icon,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  splashWindow.once('ready-to-show', () => {
    splashShownAt = Date.now();
    splashWindow?.show();
  });
  splashWindow.on('closed', () => {
    splashWindow = null;
  });
  loadSplash(splashWindow);
}

function closeSplash(then: () => void): void {
  const win = splashWindow;
  if (!win || win.isDestroyed()) {
    then();
    return;
  }
  const elapsed = splashShownAt ? Date.now() - splashShownAt : 0;
  const wait = splashShownAt ? Math.max(0, SPLASH_MIN_MS - elapsed) : SPLASH_MIN_MS;
  setTimeout(() => {
    then();
    if (win.isDestroyed()) return;
    win.webContents
      .executeJavaScript(
        `document.body.style.transition='opacity ${SPLASH_FADE_MS}ms ease';document.body.style.opacity='0';`,
      )
      .catch(() => undefined);
    setTimeout(() => {
      if (!win.isDestroyed()) win.close();
    }, SPLASH_FADE_MS);
  }, wait);
}

function createWindow(): void {
  const icon = windowIcon();

  mainWindow = new BrowserWindow({
    width: 960,
    height: 720,
    minWidth: 640,
    minHeight: 480,
    title: 'Autonomous',
    show: false,
    backgroundColor: '#0a0a0f',
    // macOS keeps its native traffic lights (hiddenInset); Windows and Linux use the custom controls.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 14 } }
      : { frame: false }),
    icon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (icon) mainWindow.setIcon(icon);
  // The Agent Browser page view is docked inside the main window as a right-side panel.
  setAgentBrowserHost(mainWindow);
  setMcpHost(mainWindow);
  setAgentTerminalHost(mainWindow);
  setTerminalPanelHost(mainWindow);
  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault();
  });
  void mainWindow.webContents.session.clearCache().finally(() => {
    if (mainWindow && !mainWindow.isDestroyed()) loadApp(mainWindow);
  });

  mainWindow.once('ready-to-show', () => closeSplash(() => {
    if (!mainWindow) return;
    const opened = mainWindow;
    opened.setAlwaysOnTop(true);
    placeWindow(opened);
    opened.setAlwaysOnTop(false);
    setTimeout(() => {
      if (opened.isDestroyed() || !opened.isMinimized()) return;
      opened.setAlwaysOnTop(true);
      placeWindow(opened);
      opened.setAlwaysOnTop(false);
    }, 400);
  }));

  mainWindow.on('close', (event) => {
    // Model clicks, Alt+F4 and similar must not close the app. The user's close button still can.
    if (!userRequestedClose && isModelDesktopActionActive()) {
      event.preventDefault();
      const win = mainWindow;
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
      }
      return;
    }
    quitting = true;
    abortAllRuns();
    stopComputerUse();
    closeIndicator();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    destroyAgentTerminal();
    shutdownMcp();
    // The overlay must not outlive the main window or keep the app running.
    closeIndicator();
  });
}

function registerIpc(): void {
  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('window:maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });

  ipcMain.handle('window:close', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    userRequestedClose = true;
    quitting = true;
    abortAllRuns();
    stopComputerUse();
    closeIndicator();
    mainWindow.close();
  });

  // Manual drag for the overlay pill. A CSS drag region on a transparent window makes Windows paint
  // a native white caption strip behind the pill, so the renderer sends pointer deltas instead.
  ipcMain.on('overlay:drag', (event, dx: unknown, dy: unknown) => {
    const win = indicatorWindow;
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    if (typeof dx !== 'number' || typeof dy !== 'number' || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const { x, y } = win.getBounds();
    win.setBounds({ x: Math.round(x + dx), y: Math.round(y + dy), width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT });
  });
  ipcMain.handle('browser:status', () => agentBrowserStatus());
  ipcMain.handle('browser:setBounds', (_event, bounds: unknown) => setAgentBrowserBounds(bounds));
  ipcMain.handle('browser:toolbar', (_event, action: string, url?: string) => handleToolbarAction(action, url));

  ipcMain.handle('terminal:status', () => {
    markTerminalRendererReady();
    return terminalSnapshot();
  });
  ipcMain.handle('terminal:write', (_event, command: unknown) => terminalWrite(typeof command === 'string' ? command : ''));
  ipcMain.handle('terminal:interrupt', () => terminalInterrupt());
  ipcMain.handle('terminal:clear', () => terminalClear());
  ipcMain.handle('terminal:restart', (_event, cwd?: unknown) => {
    terminalRestart(cwd);
    return terminalSnapshot();
  });
  ipcMain.handle('terminal:setCwd', (_event, cwd: unknown) => terminalSetCwd(cwd));

  ipcMain.handle('computer-use:status', () => computerUseStatus());

  ipcMain.handle('computer-use:start', async () => {
    saveComputerUseWanted(true);
    let result;
    try {
      result = await startComputerUse();
    } catch (error) {
      return { ok: false, active: false, error: error instanceof Error ? error.message : 'Computer use failed to start' };
    }
    if (result.ok) {
      openIndicator();
      broadcastComputerUse(true);
      broadcastComputerPaused(false);
    }
    return result;
  });

  ipcMain.handle('computer-use:stop', () => {
    saveComputerUseWanted(false);
    // Stop on the pill stops everything, like the in-app Stop: abort every chat run (model stream and tool loop).
    abortAllRuns();
    const result = stopComputerUse();
    closeIndicator();
    broadcastComputerUse(false);
    // Runs end asynchronously; if none was running, restore here.
    if (!hasActiveRuns()) restoreAfterRun();
    return result;
  });

  ipcMain.handle('computer-use:pause', () => {
    if (!isComputerUseActive()) return { paused: false };
    const paused = setComputerUsePaused(!isComputerUsePaused());
    broadcastComputerPaused(paused);
    return { paused };
  });
  ipcMain.handle('computer-use:paused', () => isComputerUsePaused());

  ipcMain.handle('computer-use:screenshot', async () => {
    try {
      return await captureScreen();
    } catch (error) {
      return { ok: false, active: isComputerUseActive(), error: error instanceof Error ? error.message : 'The screenshot failed' };
    }
  });
  const guard = async (action: () => Promise<unknown>) => {
    try {
      return await action();
    } catch (error) {
      return {
        ok: false,
        active: isComputerUseActive(),
        error: error instanceof Error ? error.message : 'That action failed',
      };
    }
  };
  ipcMain.handle('computer-use:move', (_event, x: unknown, y: unknown) => guard(() => moveMouse(x, y)));
  ipcMain.handle('computer-use:click', (_event, x: unknown, y: unknown, button: unknown) =>
    guard(() => clickMouse(x, y, button)),
  );
  ipcMain.handle('computer-use:type', (_event, text: unknown) => guard(() => typeText(text)));
  ipcMain.handle('n8n:config', () => getN8nConfig());
  ipcMain.handle('mcp:list', () => listMcpServers());
  ipcMain.handle('mcp:save', (_event, config: unknown) => saveMcpServer(config));
  ipcMain.handle('mcp:delete', (_event, id: unknown) => deleteMcpServer(id));
  ipcMain.handle('mcp:toggle', (_event, id: unknown, enabled: unknown) => toggleMcpServer(id, enabled));
  ipcMain.handle('mcp:reconnect', (_event, id: unknown) => reconnectMcpServer(id));
  ipcMain.handle('mcp:importJson', (_event, text: unknown) => importMcpJson(text));
  ipcMain.handle('n8n:save', (_event, baseUrl: unknown, apiKey: unknown) => saveN8nConfig(baseUrl, apiKey));
  ipcMain.handle('n8n:call', (_event, op: unknown, args: unknown) => n8nCall(op, args));
  ipcMain.handle('models:list', (_event, baseUrl: unknown, apiKey: unknown, useApiKey: unknown) => listModels(baseUrl, apiKey, useApiKey));
  ipcMain.handle('models:context', (_event, baseUrl: unknown, apiKey: unknown, model: unknown, useApiKey: unknown) => modelContext(baseUrl, apiKey, model, useApiKey));
  ipcMain.handle('chat:complete', (_event, payload: unknown) => completeChat(payload));

  registerUpdaterIpc();
  registerSettingsFileIpc();
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('app:set-language', (_event, language: unknown) => setLanguage(language));

  ipcMain.handle('db:load', () => {
    const init = initDb();
    if (!init.ok) throw new Error(init.error || 'Chat database is unavailable');
    return loadChats();
  });
  ipcMain.handle('db:save-chat', (_event, chat: unknown) => saveChat(chat));
  ipcMain.handle('db:delete-chat', (_event, id: unknown) => deleteChat(id));

  ipcMain.handle('chat:start', (event, payload: unknown) => startChatRun(event.sender, payload));
  ipcMain.handle('chat:abort', (_event, requestId: unknown) => abortChatRun(requestId));
  ipcMain.handle('chat:steer', (_event, requestId: unknown, content: unknown) => steerChatRun(requestId, content));
  ipcMain.handle('chat:permission', (_event, requestId: unknown, level: unknown) => setRunPermission(requestId, level));

  ipcMain.handle('chat:approve', (_event, requestId: unknown, callId: unknown, decision: unknown) =>
    resolveToolApproval(requestId, callId, decision),
  );

  // Opens a chat's working folder in the system file explorer.
  ipcMain.handle('shell:open-folder', async (_event, folder: unknown) => {
    if (typeof folder !== 'string' || !folder.trim()) return { ok: false };
    const error = await shell.openPath(folder);
    return { ok: !error, error: error || undefined };
  });

  ipcMain.handle('dialog:pick-folder', async (event, defaultPath: unknown) => {
    const parent = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow() ?? mainWindow;
    const options: Electron.OpenDialogOptions = {
      title: mt('chooseFolder'),
      properties: ['openDirectory', 'createDirectory'],
    };
    if (typeof defaultPath === 'string' && defaultPath.trim()) options.defaultPath = defaultPath.trim();
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });
}

// Register every IPC handler synchronously at startup, before any window exists,
// so a database or other init failure can never leave the renderer without handlers.
if (!squirrelExit && gotSingleInstanceLock) {
  registerIpc();
  console.log('[main] IPC handlers registered');
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    focusMainWindow();
  });
}

app.whenReady().then(() => {
  if (squirrelExit || !gotSingleInstanceLock) return;
  // Show the current computer action (and keep the pill on screen) in the floating overlay.
  setComputerActionListener((kind, detail) => {
    // The model is acting on the desktop: get our own window out of the way by minimizing it.
    if (kind !== 'read_screen' && kind !== 'screenshot') minimizeForRun();
    if (indicatorWindow && !indicatorWindow.isDestroyed()) indicatorWindow.webContents.send('computer-use:action', { kind, detail });
  });
  screen.on('display-removed', keepOverlayVisible);
  screen.on('display-metrics-changed', keepOverlayVisible);
  openSplash();
  const db = initDb();
  if (db.ok) console.log('[db] ready:', databaseFile());
  else console.error('[db] chats will not be saved:', db.error);
  createWindow();
  // MCP servers connect in the background; a slow or broken server never delays startup.
  initMcp(app.getPath('userData'));
  setTimeout(() => connectEnabledMcpServers(), 0);
  setBeforeUpdateInstall(() => {
    userRequestedClose = true;
    closeIndicator();
  });
  setRunActivityListener((active) => {
    if (!active) restoreAfterRun();
    if (!active && indicatorWindow && !indicatorWindow.isDestroyed()) {
      indicatorWindow.webContents.send('computer-use:action', { kind: 'working' });
    }
  });
  // Any other window taking focus can make Windows paint a white frame behind the pill.
  app.on('browser-window-focus', () => settleIndicator());
  app.on('browser-window-blur', () => settleIndicator());
  initUpdater();
  // Always start with Computer use off. A leftover "on" preference must not reopen the overlay.
  saveComputerUseWanted(false);
});

app.on('before-quit', (event) => {
  if (!userRequestedClose && isModelDesktopActionActive()) {
    event.preventDefault();
    focusMainWindow();
    return;
  }
  quitting = true;
  abortAllRuns();
  stopComputerUse();
  destroyAgentBrowser();
  destroyAgentTerminal();
    shutdownMcp();
  closeIndicator();
});

app.on('will-quit', () => {
  closeIndicator();
  closeDb();
});

app.on('window-all-closed', () => {
  closeIndicator();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
