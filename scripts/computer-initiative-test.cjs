const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('../node_modules/esbuild');

const root = path.resolve(__dirname, '..');
const stubs = {
  './computerUse': 'module.exports={announceComputerAction(){},computerUseSupported:()=>true,isComputerUseActive:()=>globalThis.__t.active,setInputMode(){}};',
  './agentTools': 'module.exports={executeTool:async(name,args)=>globalThis.__t.execute(name,args),needsApproval:()=>false};',
  './mcpClient': 'module.exports={isMcpToolName:()=>false,mcpToolDefinitions:()=>[],mcpToolIsReadOnly:()=>false};',
  './computerTools': 'module.exports={batchIsPassive:()=>false};',
  './unifiedComputer': 'module.exports={takeComputerScreenshot:async()=>{const t=globalThis.__t;t.captures++;return {ok:true,output:"Screenshot of display 1, 1280x720 px.",modelImage:{url:"data:image/jpeg;base64,"+t.captures,width:1280,height:720}};}};',
  './virtualCursor': 'module.exports={createVirtualCursorRun:()=>({use:fn=>fn(),end(){}})};',
  './agentPrompt': 'module.exports={buildSystemPrompt:()=> "system",chatToolDefinitions:(w,c)=>c?[{type:"function",function:{name:"computer"}}]:[],isComputerMutating:()=>true,isComputerTool:n=>["computer","window","read_ui"].includes(n),PUBLIC_COMPUTER_TOOL_NAMES:["computer","window","read_ui"]};',
};

(async () => {
  const built = await esbuild.build({
    stdin: { contents: "export * from './electron/chatRunner'; export * from './electron/computerGuard';", resolveDir: root, loader: 'ts' },
    bundle: true, write: false, platform: 'node', format: 'cjs',
    plugins: [{
      name: 'stub',
      setup(b) {
        b.onResolve({ filter: /^\.\// }, args => {
          if (args.importer.replace(/\\/g, '/').endsWith('/electron/chatRunner.ts') && stubs[args.path]) {
            return { path: args.path, namespace: 'stub' };
          }
        });
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
      },
    }],
  });
  const file = path.join(root, 'scripts', 'computer-initiative-bundle.cjs');
  const mod = new Module(file);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(root);
  mod._compile(built.outputFiles[0].text, file);
  const api = mod.exports;

  let seq = 0;
  const images = messages => messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url').map(p => p.image_url.url) : []);
  const tool = (name, args) => ({ tool: { name, args } });

  async function run(replies, active = true) {
    const id = 'test-' + (++seq);
    const requests = [];
    const t = globalThis.__t = {
      active, captures: 0,
      async execute(name) {
        if (name === 'window') {
          api.steerChatRun(id, 'Now use the other visible control.');
        }
        return { ok: true, output: 'Done.' };
      },
    };
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      const reply = replies[Math.min(requests.length - 1, replies.length - 1)];
      const delta = typeof reply === 'string'
        ? { content: reply }
        : { tool_calls: [{ index: 0, id: 'call-' + requests.length, type: 'function', function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.args) } }] };
      const body = 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: typeof reply === 'string' ? 'stop' : 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n';
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    };
    const terminal = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Runner timed out')), 5000);
      const sender = {
        isDestroyed: () => false,
        send(_channel, event) {
          if (['done', 'error', 'aborted'].includes(event.type)) {
            clearTimeout(timeout);
            resolve(event);
          }
        },
      };
      const started = api.startChatRun(sender, {
        requestId: id, baseUrl: 'http://127.0.0.1:12345/v1', apiKey: '', useApiKey: false,
        model: 'test-model', contextSize: 32000, messages: [{ role: 'user', content: 'Perform the visible task.' }],
        workMode: false, workingDirectory: null, alwaysAllow: true, permissionLevel: 'full', deepThinking: true,
      });
      if (!started.ok) { clearTimeout(timeout); reject(new Error(JSON.stringify(started))); }
    });
    assert.equal(terminal.type, 'done', JSON.stringify(terminal));
    return { requests, captures: t.captures };
  }

  let r = await run([tool('read_ui', { query: 'controls' }), 'First reply.', tool('computer', { action: 'click', x: 10, y: 10 }), 'Done.']);
  assert.equal(r.requests.length, 4);
  assert.equal(images(r.requests[0].messages).length, 1);
  assert.match(JSON.stringify(r.requests[2].messages), /Correction: you have not performed any desktop actions/);
  assert.equal(r.captures, 2);

  r = await run(['Any reply.']);
  assert.equal(r.requests.length, 2, 'only one corrective continuation');

  r = await run([tool('computer', { action: 'click', x: 10, y: 10 }), 'Done.']);
  assert.equal(r.requests.length, 2, 'accepts a reply after desktop action');

  r = await run(['Hello.'], false);
  assert.equal(r.requests.length, 1);
  assert.equal(r.captures, 0);
  assert.equal(images(r.requests[0].messages).length, 0);

  {
    // The mocked window tool steers the run.
    r = await run([tool('window', { action: 'list' }), tool('computer', { action: 'click', x: 20, y: 20 }), 'Done.']);
    assert.equal(r.captures, 2);
    const last = r.requests[1].messages;
    const steerIndex = last.findIndex(m => m.role === 'user' && m.content === 'Now use the other visible control.');
    assert(steerIndex >= 0);
    assert.equal(images(last.slice(steerIndex + 1)).at(-1), 'data:image/jpeg;base64,2');
  }
  console.log('Computer initiative self-test passed');
})().catch(error => { console.error(error); process.exit(1); });
