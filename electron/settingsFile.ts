import { app, ipcMain, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Settings live in userData/settings.json so they survive updates and localStorage resets.
// The renderer imports its old localStorage copy once, when this file does not exist yet.

type Obj = Record<string, unknown>;
const PREFIX = 'safeStorage:v1:';

// Keys that could not be decrypted are kept on disk so a temporary keychain problem cannot erase them.
let undecryptable: string | null = null;
let warned = false;

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function obj(value: unknown): value is Obj {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function errorKind(error: unknown): string {
  // JSON and decryption errors can contain parts of their input; log only the error type.
  if (error && typeof error === 'object') {
    const e = error as { name?: unknown; code?: unknown };
    return String(e.code ?? e.name ?? 'error');
  }
  return 'error';
}

function atomicWrite(value: string): void {
  const file = settingsFile();
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  writeFileSync(tmp, value, 'utf8');
  renameSync(tmp, file);
}

function encrypt(key: string): string | null {
  try {
    if (!app.isReady() || !safeStorage.isEncryptionAvailable()) throw new Error('unavailable');
    // On Linux without a keyring, safeStorage uses the basic_text backend, which still works.
    const encrypted = safeStorage.encryptString(key);
    if (safeStorage.decryptString(encrypted) !== key) throw new Error('verification failed');
    return PREFIX + encrypted.toString('base64');
  } catch {
    if (!warned) {
      warned = true;
      console.warn('[settings] secure storage is unavailable; saving the API key without encryption to avoid losing it.');
    }
    return null;
  }
}

function encode(text: string): string {
  const data: unknown = JSON.parse(text);
  if (!obj(data) || !obj(data.state)) return text;
  const state = data.state;
  const key = state.apiKey;
  if (typeof key === 'string' && key.length > 0) {
    const encrypted = encrypt(key);
    if (encrypted) {
      state.apiKey = '';
      state.apiKeyEncrypted = encrypted;
    } else {
      delete state.apiKeyEncrypted;
    }
    undecryptable = null;
  } else if (typeof state.apiKeyEncrypted === 'string') {
    // Already in the stored format.
  } else if (undecryptable) {
    state.apiKeyEncrypted = undecryptable;
  } else {
    delete state.apiKeyEncrypted;
  }
  return JSON.stringify(data);
}

function readSettings(): string | null {
  try {
    const file = settingsFile();
    if (!existsSync(file)) return null;
    const text = readFileSync(file, 'utf8');
    const data: unknown = JSON.parse(text);
    if (!obj(data) || !obj(data.state)) return text;
    const state = data.state;
    const encrypted = state.apiKeyEncrypted;
    if (typeof encrypted === 'string' && encrypted) {
      delete state.apiKeyEncrypted;
      try {
        if (!encrypted.startsWith(PREFIX)) throw new Error('unknown format');
        const decoded = safeStorage.decryptString(Buffer.from(encrypted.slice(PREFIX.length), 'base64'));
        if (!(typeof state.apiKey === 'string' && state.apiKey)) state.apiKey = decoded;
        undecryptable = null;
      } catch (error) {
        undecryptable = encrypted;
        console.error('[settings] could not decrypt the saved API key:', errorKind(error));
        if (typeof state.apiKey !== 'string') state.apiKey = '';
      }
      // A mixture written by an older version: the plaintext value is the newer one.
      if (hasPlaintext(text) && !undecryptable) migrate(text);
      return JSON.stringify(data);
    }
    if (typeof state.apiKey === 'string' && state.apiKey && app.isReady()) migrate(text);
    return text;
  } catch (error) {
    console.error('[settings] could not read settings.json:', errorKind(error));
    return null;
  }
}

function hasPlaintext(text: string): boolean {
  try {
    const data = JSON.parse(text) as { state?: { apiKey?: unknown } };
    return typeof data.state?.apiKey === 'string' && data.state.apiKey.length > 0;
  } catch {
    return false;
  }
}

function migrate(text: string): void {
  try {
    const encrypted = encode(text);
    if (!hasPlaintext(encrypted)) atomicWrite(encrypted);
  } catch (error) {
    // The original file remains if the atomic replacement fails.
    console.error('[settings] could not migrate the API key:', errorKind(error));
  }
}

function writeSettings(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 1_000_000) return false;
  try {
    JSON.parse(value);
    atomicWrite(encode(value));
    return true;
  } catch (error) {
    console.error('[settings] could not save settings.json:', errorKind(error));
    return false;
  }
}

export function migrateSettingsFile(): void {
  if (app.isReady()) readSettings();
}

export function registerSettingsFileIpc(): void {
  ipcMain.handle('settings:load', () => readSettings());
  ipcMain.handle('settings:save', (_event, value: unknown) => writeSettings(value));
}

export function savedInputMode(): 'auto' | 'background' | 'real' {
  try {
    const raw = readSettings();
    const mode = raw ? (JSON.parse(raw) as { state?: { inputMode?: unknown } }).state?.inputMode : undefined;
    return mode === 'background' || mode === 'real' ? mode : 'auto';
  } catch {
    return 'auto';
  }
}
