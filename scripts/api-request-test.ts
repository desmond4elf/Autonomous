import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
function bundle(name: string): any {
  const entry = fileURLToPath(new URL('../electron/' + name, import.meta.url));
  const out = require('esbuild').buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', external: ['electron'] });
  const Module = require('node:module');
  const m = new Module(entry);
  m.filename = entry;
  m.paths = Module._nodeModulePaths(fileURLToPath(new URL('..', import.meta.url)));
  m._compile(out.outputFiles[0].text, entry);
  return m.exports;
}
const { apiAuthHeaders, chatEndpoint, modelsEndpoint } = bundle('apiRequest.ts');
const { listModels } = bundle('listModels.ts');

async function main(): Promise<void> {
  const cases: [string, string][] = [
    ['https://ai.meshruby.net', 'https://ai.meshruby.net/v1'],
    [' https://ai.meshruby.net/// ', 'https://ai.meshruby.net/v1'],
    ['https://ai.meshruby.net/v1', 'https://ai.meshruby.net/v1'],
    ['https://ai.meshruby.net/v1/', 'https://ai.meshruby.net/v1'],
    ['http://localhost:11434/v1', 'http://localhost:11434/v1'],
    ['https://proxy.example/ollama/', 'https://proxy.example/ollama/v1'],
    ['https://generativelanguage.googleapis.com/v1beta/openai/', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ];
  for (const invalid of ['', 'not a url', 'ftp://example.com']) assert.equal(chatEndpoint(invalid), null);
  assert.equal(chatEndpoint('https://ai.meshruby.net/v1/chat/completions'), 'https://ai.meshruby.net/v1/chat/completions');

  const original = globalThis.fetch;
  const calls: { url: string; authorization: string | null }[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    calls.push({ url: String(input), authorization: new Headers(init?.headers).get('Authorization') });
    return new Response(JSON.stringify({ data: [{ id: 'm' }] }), { status: 200 });
  }) as typeof fetch;
  try {
    for (const [base, expected] of cases) {
      assert.equal(chatEndpoint(base), expected + '/chat/completions');
      assert.equal(modelsEndpoint(base), expected + '/models');
      for (const key of [' test-secret ', '']) {
        assert.deepEqual(apiAuthHeaders(key), key ? { Authorization: 'Bearer test-secret' } : {});
        await listModels(base, key, Boolean(key));
        assert.deepEqual(calls[calls.length - 1], { url: expected + '/models', authorization: key ? 'Bearer test-secret' : null });
      }
    }
    assert.deepEqual(apiAuthHeaders('test-secret', false), {});
  } finally {
    globalThis.fetch = original;
  }
  console.log('API request tests passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
