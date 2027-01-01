export const FALLBACK_CONTEXT_SIZE = 32768;

/** Published context windows, used only when the provider does not report one. */
const KNOWN: [RegExp, number][] = [
  [/^gpt-oss(?::|[-/]|$)/, 131072],
  [/^qwen3\.5(?::|[-/]|$)/, 262144],
  [/^qwen3(?:-coder)?(?::|[-/]|$)/, 262144],
  [/^qwen2\.5(?:-vl)?(?::|[-/]|$)/, 32768],
  [/^gpt-4\.1(?:$|-)/, 1047576],
  [/^gpt-4o(?:$|-)/, 128000],
  [/^gpt-4-turbo(?:$|-)/, 128000],
  [/^gpt-5(?:$|-)/, 400000],
  [/^gpt-3\.5-turbo(?:$|-)/, 16385],
  [/^o[134](?:$|-)/, 200000],
  [/^claude-(?:3-5|3\.5|3-7|3\.7|3)(?:-|$)/, 200000],
  [/^claude-(?:sonnet|opus|haiku)-4(?:[-.][0156])?(?:-|$)/, 200000],
  [/^gemini-1\.5-pro(?:$|-)/, 2097152],
  [/^gemini-(?:1\.5-flash|2(?:\.5)?(?:-|$)|3(?:[-.]|$))/, 1048576],
  [/^grok-4(?:$|-)/, 256000],
  [/^grok-3(?:$|-)/, 131072],
  [/^deepseek-(?:r1|v3)(?:$|[-:])/, 128000],
  [/^llama-?3(?:\.1|\.2|\.3)(?:$|[-:])/, 131072],
  [/^llama-?4(?:$|[-:])/, 262144],
  [/^llama-?3(?:$|[-:])/, 8192],
  [/^mistral-large(?:$|[-:])/, 128000],
  [/^mistral(?:$|:)/, 32768],
  [/^gemma-?3(?:$|[-:])/, 131072],
  [/^phi-?4(?:$|[-:])/, 16384],
];

export function knownModelContext(model: string): number | null {
  const name = model.trim().toLowerCase().split('/').pop() ?? '';
  if (!name) return null;
  for (const [pattern, size] of KNOWN) {
    if (pattern.test(name)) return size;
  }
  return null;
}

export function formatContext(size: number): { value: string; short: string } {
  const short = size >= 1000000
    ? (size / 1000000).toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'M'
    : size >= 1000
      ? (size % 1024 === 0 ? size / 1024 : size / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'k'
      : String(size);
  return { value: size.toLocaleString('en-US'), short };
}

export function formatModelContext(size: number): string {
  const f = formatContext(size);
  return size >= 1000 ? f.value + ' (' + f.short + ')' : f.value;
}
