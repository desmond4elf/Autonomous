import { app } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type Language = 'en';

let current: Language | null = null;

function file(): string {
  return path.join(app.getPath('userData'), 'language.json');
}

/** Language chosen in Settings, stored by the main process so dialogs and the splash can use it. */
export function getLanguage(): Language {
  if (current) return current;
  try {
    if (existsSync(file())) {
      const data = JSON.parse(readFileSync(file(), 'utf8')) as { language?: unknown };
      current = 'en';
      return current;
    }
  } catch {
    // fall through to default
  }
  current = 'en';
  return current;
}

export function setLanguage(value: unknown): Language {
  current = 'en';
  try {
    writeFileSync(file(), JSON.stringify({ language: current }), 'utf8');
  } catch (error) {
    console.error('[i18n] could not save language', error);
  }
  return current;
}

const STRINGS = {
  en: { chooseFolder: 'Choose a folder for this chat' },
} as const;

export function mt(key: keyof (typeof STRINGS)['en']): string {
  return STRINGS[getLanguage()][key];
}
