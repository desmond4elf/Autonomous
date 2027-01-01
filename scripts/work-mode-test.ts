import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { folderExists, MISSING_WORK_FOLDER, resolveCommandFolder } from '../electron/commandFolder.ts';
import { normalizeBatchStep } from '../electron/batchPlan.ts';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const source = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');

// Load Electron main-process modules with mocked dependencies.
async function load(name: string, stubs: Record<string, unknown> = {}): any {
  const result = await require('esbuild').build({
    entryPoints: [path.join(root, name)],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    logLevel: 'silent',
    plugins: [{
      name: 'stubs',
      setup(build: any) {
        build.onResolve({ filter: /.*/ }, (args: any) => {
          if (args.path in stubs) return { path: args.path, namespace: 'stub' };
          return undefined;
        });
        build.onLoad({ filter: /.*/, namespace: 'stub' }, (args: any) => ({
          contents: 'module.exports = requireStub(' + JSON.stringify(args.path) + ');',
          loader: 'js',
        }));
      },
    }],
  });
  const Module = require('node:module');
  const m = new Module(path.join(root, 'scripts', 'mock.cjs'));
  m.filename = path.join(root, 'scripts', 'mock.cjs');
  m.paths = Module._nodeModulePaths(root);
    m._compile('const requireStub=(key)=>globalThis.__ea38Stubs[key];\n' + result.outputFiles[0].text, m.filename);
  return m.exports;
}
const globalThisAny = globalThis as any;
globalThisAny.__ea38Stubs = {};
async function loadWith(name: string, stubs: Record<string, unknown>): Promise<any> {
  Object.assign(globalThisAny.__ea38Stubs, stubs);
  return load(name, stubs);
}

async function main(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workmode-'));
  try {
    const work = path.join(tmp, 'work');
    const home = path.join(tmp, 'home');
    fs.mkdirSync(work);
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(work, 'a.txt'), 'hello');

    assert.equal(folderExists(work), true);
    assert.deepEqual(resolveCommandFolder(work, { home }, true), { dir: work, note: '' });
    // Chat mode always uses the home folder, even if an old folder is still recorded.
    assert.equal(resolveCommandFolder(work, { home }, false).dir, home);
    assert.equal(resolveCommandFolder('', { home }, false).dir, home);

    const tools = await loadWith('electron/agentTools.ts', {
      electron: {},
      './computerTools': { executeComputerTool: async () => ({ ok: true, output: '' }), withForegroundSummary: async () => ({}) },
    });
    assert.ok(tools.executeTool);

    fs.rmSync(work, { recursive: true });
    const missing = resolveCommandFolder(work, { home }, true);
    assert.equal(missing.missing, true);
    assert.match(missing.note, /working folder does not exist/);
    assert.doesNotMatch(missing.note, /Chat mode/);
    assert.equal(fs.existsSync(work), false, 'a missing Work folder must not be recreated');

    for (const name of ['list_dir', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_command']) {
      const out = await tools.executeTool(name, JSON.stringify({ path: 'b.txt', content: 'x', command: 'echo x' }), work, new AbortController().signal, { workMode: true });
      assert.equal(out.ok, false, name);
      assert.ok(out.output.startsWith(MISSING_WORK_FOLDER), name + ': ' + out.output);
      assert.equal(fs.existsSync(work), false, name + ' must not recreate the folder');
    }

    const chat = await tools.executeTool('run_command', JSON.stringify({ command: process.platform === 'win32' ? '(Get-Location).Path' : 'pwd' }), work, new AbortController().signal, { workMode: false });
    assert.equal(chat.ok, true, chat.output);
    assert.ok(chat.output.toLowerCase().includes(fs.realpathSync(os.homedir()).toLowerCase()) || chat.output.toLowerCase().includes(os.homedir().toLowerCase()), chat.output);

    fs.writeFileSync(work, 'not a directory');
    assert.equal(folderExists(work), false);

    const runner = await loadWith('electron/chatRunner.ts', {
      electron: {},
      './computerTools': { executeComputerTool: async () => ({}), withForegroundSummary: async () => ({}), batchIsPassive: () => false },
    });
    for (const name of ['computer_click', 'computer_drag', 'computer_type', 'computer_click_element', 'computer_batch', 'computer_actions', 'run_command']) {
      assert.equal(runner.requiresApproval(name, 'ask'), true, name + ' ask');
      assert.equal(runner.requiresApproval(name, 'auto-edit'), true, name + ' auto-edit');
      assert.equal(runner.requiresApproval(name, 'full'), false, name + ' full');
    }
    assert.equal(runner.requiresApproval('write_file', 'auto-edit'), false);
    assert.equal(runner.requiresApproval('computer_screenshot', 'ask'), false);

    for (const name of ['computer_click_target', 'computer_drag_target', 'computer_scroll_target', 'computer_type_target']) assert.equal(normalizeBatchStep({ tool: name, args: {} }), null);
    assert.equal(normalizeBatchStep({ tool: 'computer_click_element', args: {} })?.tool, 'computer_click_element');

    // Saved chats keep their mode; a missing folder never switches the chat or adds a notice.
    for (const name of ['electron/db/index.ts', 'src/lib/persistence.ts', 'src/store/chatStore.ts', 'src/lib/runChat.ts', 'electron/chatRunner.ts']) {
      assert.doesNotMatch(source(name), /normalizeWorkMode|exitWorkMode|checkWorkFolders|work-folder-missing/, name);
    }
    assert.match(source('electron/db/index.ts'), /workMode: Boolean\(row\.workMode\)/);
    assert.match(source('src/components/input/ComposerToolbar.tsx'), /setWorkMode\(session\.id, Boolean\(picked && current\.workingDirectory\)\)/);
    assert.match(source('src/components/input/ComposerToolbar.tsx'), /<PermissionSelect session=\{session\} disabled=\{false\}/);
    assert.equal(JSON.parse(source('src/locales/en.json')).work.folderMissing, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('work mode and access level tests passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
