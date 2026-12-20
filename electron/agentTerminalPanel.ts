import type { BrowserWindow } from 'electron';

let host: BrowserWindow | null = null;
let pending = false;
let rendererReady = false;

export function setTerminalPanelHost(win: BrowserWindow): void {
  host = win;
  win.webContents.on('did-finish-load', () => {
    if (host === win) rendererReady = false;
  });
  win.on('closed', () => {
    if (host === win) {
      host = null;
      rendererReady = false;
    }
  });
}

function live(): BrowserWindow | null {
  return host && !host.isDestroyed() && !host.webContents.isDestroyed() ? host : null;
}

/** The renderer reports it is listening (called together with its terminal status request). */
export function markTerminalRendererReady(): void {
  rendererReady = true;
  const win = live();
  if (pending && win && !win.webContents.isLoading()) {
    pending = false;
    win.webContents.send('terminal:requestOpen');
  }
}

/** Expands the right panel and switches it to the Terminal tab. */
export function requestTerminalPanel(): void {
  const win = live();
  if (!win || win.webContents.isLoading() || !rendererReady) {
    pending = true;
    return;
  }
  win.webContents.send('terminal:requestOpen');
}
