import type { CSSProperties } from 'react';

/** A run of terminal text sharing one style. */
export interface AnsiSpan {
  text: string;
  style: CSSProperties;
}

interface SgrState {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  inverse?: boolean;
  hidden?: boolean;
}

const BASE = ['#3b3f4c', '#f87171', '#4ade80', '#facc15', '#60a5fa', '#e879f9', '#22d3ee', '#d6dae8'];
const BRIGHT = ['#6b7280', '#fca5a5', '#86efac', '#fde047', '#93c5fd', '#f0abfc', '#67e8f9', '#ffffff'];

/** xterm 256-colour palette. */
export function color256(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
  if (n < 8) return BASE[n];
  if (n < 16) return BRIGHT[n - 8];
  if (n < 232) {
    const i = n - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    const r = steps[Math.floor(i / 36)];
    const g = steps[Math.floor((i % 36) / 6)];
    const b = steps[i % 6];
    return `rgb(${r}, ${g}, ${b})`;
  }
  const v = 8 + (n - 232) * 10;
  return `rgb(${v}, ${v}, ${v})`;
}

function toStyle(s: SgrState): CSSProperties {
  const style: CSSProperties = {};
  let fg = s.fg;
  let bg = s.bg;
  if (s.inverse) {
    const tmp = fg ?? '#d6dae8';
    fg = bg ?? '#0a0a10';
    bg = tmp;
  }
  if (fg) style.color = fg;
  if (bg) style.backgroundColor = bg;
  if (s.bold) style.fontWeight = 700;
  if (s.dim) style.opacity = 0.65;
  if (s.italic) style.fontStyle = 'italic';
  const deco = [s.underline ? 'underline' : '', s.strike ? 'line-through' : ''].filter(Boolean).join(' ');
  if (deco) style.textDecoration = deco;
  if (s.hidden) style.visibility = 'hidden';
  return style;
}

function applySgr(state: SgrState, params: string): SgrState {
  const next = { ...state };
  // Normalise colon-form extended colours (38:2::r:g:b / 38:5:n) to semicolons.
  const parts = (params === '' ? '0' : params).replace(/:/g, ';').split(';');
  for (let i = 0; i < parts.length; i += 1) {
    const code = parts[i] === '' ? 0 : Number(parts[i]);
    if (!Number.isFinite(code)) continue;
    if (code === 0) {
      for (const key of Object.keys(next) as (keyof SgrState)[]) delete next[key];
    } else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 7) next.inverse = true;
    else if (code === 8) next.hidden = true;
    else if (code === 9) next.strike = true;
    else if (code === 22) {
      next.bold = false;
      next.dim = false;
    } else if (code === 23) next.italic = false;
    else if (code === 24) next.underline = false;
    else if (code === 27) next.inverse = false;
    else if (code === 28) next.hidden = false;
    else if (code === 29) next.strike = false;
    else if (code >= 30 && code <= 37) next.fg = BASE[code - 30];
    else if (code >= 90 && code <= 97) next.fg = BRIGHT[code - 90];
    else if (code === 39) delete next.fg;
    else if (code >= 40 && code <= 47) next.bg = BASE[code - 40];
    else if (code >= 100 && code <= 107) next.bg = BRIGHT[code - 100];
    else if (code === 49) delete next.bg;
    else if (code === 38 || code === 48) {
      const mode = Number(parts[i + 1]);
      let color: string | undefined;
      if (mode === 5) {
        color = color256(Number(parts[i + 2]));
        i += 2;
      } else if (mode === 2) {
        let offset = i + 2;
        // Colon form may include a colour-space id: 38:2:<space>:r:g:b -> 4 extra parts.
        if (parts.length - offset >= 4 && parts[i + 1] !== undefined && params.includes(':')) offset += 1;
        const [r, g, b] = [parts[offset], parts[offset + 1], parts[offset + 2]].map(Number);
        if ([r, g, b].every((v) => Number.isFinite(v))) color = `rgb(${r & 255}, ${g & 255}, ${b & 255})`;
        i = offset + 2;
      } else {
        i += 1;
      }
      if (color) {
        if (code === 38) next.fg = color;
        else next.bg = color;
      }
    }
  }
  return next;
}

// OSC / DCS / PM / APC strings, then CSI sequences, then two-character escapes.
const TOKEN = /\u001b\][\s\S]*?(?:\u0007|\u001b\\)|\u001b[P^_X][\s\S]*?(?:\u001b\\|\u0007)|[\u001b\u009b]\[([0-9:;<=>?]*)([ -/]*)([@-~])|\u001b[@-Z\\-_]|[\u0000-\u0008\u000b\u000e-\u001a\u001c-\u001f]/g;

/**
 * Parses text with ANSI escape codes into styled spans.
 * SGR (colour/style) codes become styles; every other control or escape sequence is removed.
 */
export function parseAnsi(input: string): AnsiSpan[] {
  const text = input.replace(/\r\n/g, '\n').replace(/[^\n]\r/g, '');
  const spans: AnsiSpan[] = [];
  let state: SgrState = {};
  let last = 0;
  const pushText = (chunk: string) => {
    if (!chunk) return;
    const style = toStyle(state);
    const prev = spans[spans.length - 1];
    if (prev && JSON.stringify(prev.style) === JSON.stringify(style)) prev.text += chunk;
    else spans.push({ text: chunk, style });
  };
  TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN.exec(text))) {
    pushText(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[3] === 'm' && !m[2]) state = applySgr(state, m[1] ?? '');
  }
  pushText(text.slice(last));
  return spans;
}
