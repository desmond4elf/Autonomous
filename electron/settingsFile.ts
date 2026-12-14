import { app, ipcMain } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Settings live in userData/settings.json so they survive updates and localStorage resets.
// The renderer imports its old localStorage copy once, when this file does not exist yet.

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readSettings(): string | null {
  try {
    const file = settingsFile();
    if (!existsSync(file)) return null;
    const text = readFileSync(file, 'utf8');
    JSON.parse(text);
    return text;
  } catch (error) {
    console.error('[settings] could not read settings.json:', error);
    return null;
  }
}

function writeSettings(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 1_000_000) return false;
  try {
    JSON.parse(value);
    const file = settingsFile();
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    writeFileSync(tmp, value, 'utf8');
    renameSync(tmp, file);
    return true;
  } catch (error) {
    console.error('[settings] could not save settings.json:', error);
    return false;
  }
}

export function registerSettingsFileIpc(): void {
  ipcMain.handle('settings:load', () => readSettings());
  ipcMain.handle('settings:save', (_event, value: unknown) => writeSettings(value));
}
