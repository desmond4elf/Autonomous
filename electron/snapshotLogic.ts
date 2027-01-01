// Pure logic for screen snapshots and image trimming. No Electron imports, so Node can unit-test it.

export interface WindowState {
  /** Window handle / id, or '' when unknown. */
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Snapshot {
  id: string;
  at: number;
  window: WindowState | null;
  /** Visible windows when the image was taken, top to bottom. */
  windows?: WindowState[];
  displayId?: number;
  imgW: number;
  imgH: number;
}

export type StaleReason = 'unknown' | 'window' | 'moved' | 'resized' | 'screen';

/** Tolerance in pixels for window moves/resizes that do not matter. */
const TOLERANCE = 4;

/** Windows can change which one is in front without changing the coordinates in another window. */
export function staleReason(snapshot: Snapshot | undefined, current: WindowState | null, imgW: number, imgH: number): StaleReason | null {
  if (!snapshot) return 'unknown';
  if (snapshot.imgW !== imgW || snapshot.imgH !== imgH) return 'screen';
  const before = snapshot.window;
  if (!before || !current || !before.id || !current.id) return null;
  if (before.id !== current.id) return null;
  if (Math.abs(before.w - current.w) > TOLERANCE || Math.abs(before.h - current.h) > TOLERANCE) return 'resized';
  if (Math.abs(before.x - current.x) > TOLERANCE || Math.abs(before.y - current.y) > TOLERANCE) return 'moved';
  return null;
}

export function windowAt<T extends WindowState>(windows: T[], x: number, y: number): T | undefined {
  return windows.find((w) => x >= w.x && y >= w.y && x < w.x + w.w && y < w.y + w.h);
}

/** Compare the exact window that was under the requested point with that same window now. */
export function targetStaleReason(before: WindowState, current: (WindowState & { state?: string }) | null): StaleReason | null {
  if (!current || current.state === 'minimized') return 'window';
  if (Math.abs(before.w - current.w) > TOLERANCE || Math.abs(before.h - current.h) > TOLERANCE) return 'resized';
  if (Math.abs(before.x - current.x) > TOLERANCE || Math.abs(before.y - current.y) > TOLERANCE) return 'moved';
  return null;
}

export function computerErrorHint(message: string): string {
  if (/UAC|secure desktop|administrator/i.test(message)) {
    return message + (/ask the user/i.test(message) ? '' : ' Ask the user to handle this Windows security prompt.');
  }
  if (/Next:/i.test(message) || message === 'Computer use is off.') return message;
  return message + ' Next: check the screenshot, correct the arguments, and retry or use another method. Do not stop after one failed attempt.';
}

export function staleMessage(id: string, reason: StaleReason): string {
  const why =
    reason === 'unknown'
      ? `snapshot_id "${id}" is not known (it may be from an earlier screen image that is no longer tracked)`
      : reason === 'window'
        ? 'the target window was closed, minimized or covered by another window'
        : reason === 'moved'
          ? 'the target window moved'
          : reason === 'resized'
            ? 'the target window was resized'
            : 'the screen size changed';
  return `Not done: coordinates from ${id} are out of date because ${why}. Use coordinates from the latest screenshot.`;
}

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
interface Msg {
  role: string;
  content: string | null | Part[];
}

export const IMAGE_PLACEHOLDER = '[earlier screen image removed]';

/**
 * Keeps only the last `keep` image parts across the conversation and replaces older ones
 * with a short text placeholder. Returns a new array; input is not mutated.
 */
export function trimOldImages<T extends Msg>(messages: T[], keep = 3): { messages: T[]; removed: number; kept: number } {
  let total = 0;
  for (const m of messages) {
    if (Array.isArray(m.content)) total += m.content.filter((p) => p.type === 'image_url').length;
  }
  let toRemove = Math.max(0, total - Math.max(0, keep));
  const removed = toRemove;
  if (!toRemove) return { messages, removed: 0, kept: total };
  const out = messages.map((m) => {
    if (!Array.isArray(m.content) || toRemove === 0) return m;
    let changed = false;
    const content = m.content.map((p) => {
      if (p.type === 'image_url' && toRemove > 0) {
        toRemove -= 1;
        changed = true;
        return { type: 'text' as const, text: IMAGE_PLACEHOLDER };
      }
      return p;
    });
    return changed ? { ...m, content } : m;
  });
  return { messages: out, removed, kept: total - removed };
}
