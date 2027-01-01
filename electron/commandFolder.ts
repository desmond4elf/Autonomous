// Chooses the working folder for run_command. Never creates a folder.
import { statSync } from 'node:fs';
import os from 'node:os';

export interface CommandFolder {
  dir: string;
  /** Note for the model when the chat folder was not used. */
  note: string;
  /** True when Work mode's folder was deleted or moved. */
  missing?: boolean;
}

export function folderExists(p: unknown): boolean {
  if (typeof p !== 'string' || !p.trim()) return false;
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export const MISSING_WORK_FOLDER =
  'The working folder does not exist. It may have been deleted or moved. It was not recreated.';

export function resolveCommandFolder(
  root: string | null | undefined,
  deps: { home?: string; isDir?: (p: string) => boolean } = {},
  workMode = true,
): CommandFolder {
  const home = deps.home ?? os.homedir();
  const dirOk = deps.isDir ?? folderExists;
  const wanted = typeof root === 'string' ? root.trim() : '';
  if (!workMode || !wanted) return { dir: home, note: 'Commands in this chat run in the user home folder. Computer use is independent of this and uses the computer_* tools.' };
  if (dirOk(wanted)) return { dir: wanted, note: '' };
  return { dir: home, note: MISSING_WORK_FOLDER, missing: true };
}
