// Windows end-to-end self-test. Creates its own windows and refuses input to any other window.
// Run: node scripts/computer-use-selftest/run.cjs [--quick]
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const readline = require('readline');

if (process.platform !== 'win32') {
  console.error('This self-test runs on Windows.');
  process.exit(1);
}
const root = path.resolve(__dirname, '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autonomous-selftest-'));
const id = String(process.pid);
const titles = {
  form: 'Autonomous selftest form ' + id,
  cover: 'Autonomous selftest cover ' + id,
  web: 'Autonomous selftest web ' + id,
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
const unb64 = s => Buffer.from(String(s || ''), 'base64').toString('utf8');
const children = [];
const ownedPids = new Set();
const ownedHandles = new Set();
const results = [];
let input, inspect, server, web = {}, webClear = false, originalCursor = null, clipboardSaved = false;

function launch(exe, args, options = {}) {
  const p = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...options });
  p.on('error', e => { p.failure = e; });
  children.push(p);
  return p;
}
function psArgs(file, args = []) {
  return ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args];
}
function helper(file, initial, args = [], sta = false) {
  const a = psArgs(file, args);
  if (sta) a.unshift('-STA');
  const p = launch('powershell.exe', a);
  let queue = [], err = '', closed = false;
  const waiters = [];
  p.stderr.on('data', d => { err = (err + d.toString()).slice(-3000); });
  p.stdin.on('error', () => {});
  readline.createInterface({ input: p.stdout }).on('line', line => {
    if (waiters.length) waiters.shift().resolve(line.trim());
    else queue.push(line.trim());
  });
  p.on('close', () => {
    closed = true;
    while (waiters.length) waiters.shift().reject(new Error('Helper exited: ' + err));
  });
  function next(timeout = 30000) {
    if (queue.length) return Promise.resolve(queue.shift());
    if (closed) return Promise.reject(new Error('Helper exited: ' + err));
    return new Promise((resolve, reject) => {
      const w = {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); }
      };
      const timer = setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error('Helper timed out: ' + err));
      }, timeout);
      waiters.push(w);
    });
  }
  let chain = initial ? next() : Promise.resolve();
  return {
    process: p,
    send(line) {
      const run = chain.then(() => {
        const pending = next();
        p.stdin.write(line + '\n');
        return pending;
      });
      chain = run.catch(() => {});
      return run;
    },
    json: async function (line) {
      const out = await this.send(line);
      try { return JSON.parse(out); } catch { throw new Error(line.split(' ')[0] + ' returned ' + out); }
    }
  };
}
async function until(fn, timeout = 5000, interval = 150) {
  const end = Date.now() + timeout;
  let last;
  do {
    try { last = await fn(); if (last) return last; } catch (e) { last = false; }
    await sleep(interval);
  } while (Date.now() < end);
  return last;
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
}
const state = () => readJson(path.join(dir, 'state.json'));
async function formCommand(c) {
  fs.writeFileSync(path.join(dir, 'command.json'), JSON.stringify(c));
  await until(() => !fs.existsSync(path.join(dir, 'command.json')), 3000);
  await sleep(180);
}
function decodeWindow(w) {
  return { ...w, title: unb64(w.title), cls: unb64(w.class) };
}
async function windows() {
  return (await inspect.json('LIST')).map(decodeWindow);
}
async function findWindow(part) {
  return until(async () => {
    const w = (await windows()).find(x => x.title.includes(part));
    if (w) { ownedHandles.add(w.h); ownedPids.add(w.pid); }
    return w;
  }, 10000);
}
function owned(w) {
  if (!w) return false;
  return ownedHandles.has(w.h) || ownedHandles.has(w.root) || ownedHandles.has(w.owner) ||
    // Browser and Notepad processes are recorded only when this test launched them.
    ownedPids.has(w.pid);
}
async function test(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', detail: detail ? String(detail) : '' });
    console.log('PASS  ' + name + (detail ? ' — ' + detail : ''));
  } catch (e) {
    results.push({ name, status: 'FAIL', detail: e.message });
    console.log('FAIL  ' + name + ' — ' + e.message);
  }
  results[results.length - 1].ms = Date.now() - start;
}
function assert(ok, message) { if (!ok) throw new Error(message || 'Assertion failed'); }

async function uia(req) {
  return await new Promise(resolve => {
    const p = spawn('powershell.exe', psArgs(path.join(root, 'electron', 'win-uia.ps1')), {
      windowsHide: true, env: { ...process.env, EA_UIA_REQUEST: JSON.stringify({ depth: 10, max: 300, ...req }) }
    });
    let out = '', err = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => err += d);
    const timer = setTimeout(() => p.kill(), 30000);
    p.on('close', () => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out.slice(out.indexOf('{')));
        if (r.items && !Array.isArray(r.items)) r.items = [r.items];
        resolve(r);
      } catch { resolve({ ok: false, error: err || out || 'No UIA response' }); }
    });
  });
}
async function element(window, name, type) {
  const r = await uia({ op: 'read', window });
  if (!r.ok) throw new Error(r.error);
  const list = r.items || [];
  const found = list.find(e => e.name === name && (!type || e.type === type)) ||
    list.find(e => e.name && e.name.includes(name) && (!type || e.type === type));
  if (!found) throw new Error('UIA element "' + name + '" not found in "' + window + '". Seen: ' + list.map(e => e.type + ':' + e.name).slice(0, 35).join(', '));
  return found;
}
async function act(window, name, extra = {}, type) {
  const e = await element(window, name, type);
  const r = await uia({ op: 'find', window, id: e.id, name: '', ...extra });
  if (!r.ok) throw new Error(r.error);
  return { ...r, element: e };
}

async function guardPoint(x, y) {
  let w = decodeWindow(await inspect.json('AT ' + Math.round(x) + ' ' + Math.round(y)));
  // Wait for a temporary system notification to disappear; never dismiss or click it.
  const end = Date.now() + 15000;
  while (!owned(w) && w.cls === 'Windows.UI.Core.CoreWindow' && Date.now() < end) {
    await sleep(500);
    w = decodeWindow(await inspect.json('AT ' + Math.round(x) + ' ' + Math.round(y)));
  }
  // Menus are separate top-level windows owned by the same test process.
  if (!owned(w)) throw new Error('Skipped for safety: point ' + x + ',' + y + ' is on a window not created by this test (' + (w.cls || 'none') + ': ' + (w.title || '') + ')');
  return w;
}
async function guardForeground() {
  const w = decodeWindow(await inspect.json('FG'));
  if (!owned(w)) throw new Error('Skipped for safety: keyboard input would go to a window not created by this test (' + (w.cls || 'none') + ': ' + (w.title || '') + ')');
}
async function send(line) {
  const p = line.split(' ');
  const cmd = p[0];
  if (['CLICK', 'BGCLICK', 'MOVE', 'BGMOVE', 'SCROLL', 'BGSCROLL'].includes(cmd)) await guardPoint(+p[1], +p[2]);
  if (cmd === 'DRAG' || cmd === 'BGDRAG') { await guardPoint(+p[1], +p[2]); await guardPoint(+p[3], +p[4]); }
  if (cmd === 'TYPE' || cmd === 'KEY') await guardForeground();
  if (cmd === 'BGTYPE' || cmd === 'BGKEY') {
    // Background keyboard commands only follow a guarded background click in this test.
    if (!backgroundReady) throw new Error('Background keyboard test needs a guarded click first');
  }
  const out = await input.send(line);
  if (cmd === 'BGCLICK' && out === 'OK') backgroundReady = true;
  if (out.startsWith('ERR')) throw new Error(cmd + ': ' + out);
  await sleep(120);
  return out;
}
let backgroundReady = false;
async function click(p, button = 'left', count = 1, bg = false) {
  assert(p, 'No target position');
  return send((bg ? 'BGCLICK ' : 'CLICK ') + Math.round(p[0]) + ' ' + Math.round(p[1]) + ' ' + button + ' ' + count);
}
const key = k => send('KEY ' + b64(k));
const type = t => send('TYPE ' + b64(t));
const fp = name => state().pos && state().pos[name];

async function expect(fn, message, timeout = 2500) {
  if (!(await until(fn, timeout))) {
    const s = state();
    throw new Error(message + ' | form events=' + JSON.stringify(s.events || []).slice(0, 300) + ' edit=' + JSON.stringify(s.edit) + ' | web=' + JSON.stringify({ input: web.input, events: web.events || [] }).slice(0, 400));
  }
}
let cover;
async function makeBackground() {
  // A real click on our own cover window makes every other test window a background window.
  await click([cover.rect[0] + 70, cover.rect[1] + 55]);
  const fg = decodeWindow(await inspect.json('FG'));
  assert(fg.root === cover.h, 'Could not put the test cover window in front');
}
function webPos(name) {
  assert(web.pos && web.pos[name], 'Web page is not ready');
  const w = webWindowRect || [1000, 40, 1780, 720];
  const dpr = web.dpr || 1;
  if (webViewport) {
    return [webViewport[0] + web.pos[name][0] * webScale[0], webViewport[1] + web.pos[name][1] * webScale[1]];
  }
  const border = Math.max(0, ((w[2] - w[0]) - web.innerWidth * dpr) / 2);
  return [w[0] + border + web.pos[name][0] * dpr, w[3] - border - web.innerHeight * dpr + web.pos[name][1] * dpr];
}
let webWindowRect = null, webViewport = null, webScale = [1, 1];

let formWindow, browser, notepad, coverProcess;
const notepadFile = path.join(dir, 'autonomous-selftest-note-' + id + '.txt');
const pickFile = path.join(dir, 'autonomous-selftest-pick-' + id + '.txt');
const saveFile = path.join(dir, 'autonomous-selftest-save-' + id + '.txt');

async function start() {
  input = helper(path.join(root,'electron','win-input.ps1'), true);
  inspect = helper(path.join(__dirname,'inspect.ps1'), false, [], true);
  originalCursor = await input.send('POS');
  await inspect.send('CLIPSAVE'); clipboardSaved = true;
  fs.writeFileSync(notepadFile, '');
  fs.writeFileSync(pickFile, 'pick');

  const form = launch('powershell.exe', psArgs(path.join(__dirname,'form.ps1'), ['-Dir',dir,'-Title',titles.form]), { windowsHide: false });
  ownedPids.add(form.pid);
  formWindow = await findWindow(titles.form);
  assert(formWindow, 'WinForms test window did not start. ' + await stderrOf(form));

  const coverFile = path.join(dir,'cover.ps1');
  fs.writeFileSync(coverFile,
    "Add-Type -AssemblyName System.Windows.Forms\n" +
    "Add-Type -AssemblyName System.Drawing\n" +
    "$f=New-Object System.Windows.Forms.Form\n" +
    "$f.Text='" + titles.cover + "'\n" +
    "$f.StartPosition='Manual'\n$f.Left=1550\n$f.Top=820\n$f.Width=300\n$f.Height=150\n$f.TopMost=$true\n" +
    "[System.Windows.Forms.Application]::Run($f)\n");
  coverProcess = launch('powershell.exe', psArgs(coverFile), { windowsHide: false });
  ownedPids.add(coverProcess.pid);
  cover = await findWindow(titles.cover);
  assert(cover, 'Cover test window did not start');
  await inspect.send('TOP ' + cover.h + ' 980 820 300 150');
  cover = (await windows()).find(w => w.h === cover.h);

  server = http.createServer((req,res) => {
    if (req.url === '/state' && req.method === 'POST') {
      let body=''; req.setEncoding('utf8'); req.on('data',d=>body+=d);
      req.on('end',()=>{ try { web=JSON.parse(body); } catch {} res.end('ok'); });
    } else if (req.url === '/poll') {
      res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({clear:webClear})); webClear=false;
    } else if (req.url === '/') {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end(fs.readFileSync(path.join(__dirname,'page.html'),'utf8').replace('<title>Self-test browser</title>','<title>'+titles.web+'</title>'));
    } else { res.statusCode=404; res.end(); }
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const browserExe = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google','Chrome','Application','chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].find(f=>fs.existsSync(f));
  if (browserExe) {
    const args = [
      '--user-data-dir=' + path.join(dir,'browser'),
      '--app=http://127.0.0.1:' + server.address().port + '/',
      '--window-position=1000,40','--window-size=820,760',
      '--no-first-run','--no-default-browser-check','--disable-sync',
      '--force-renderer-accessibility',
      '--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'
    ];
    const proc=launch(browserExe,args,{windowsHide:false});
    ownedPids.add(proc.pid);
    browser=await findWindow(titles.web);
    if(browser){
      await inspect.send('TOP '+browser.h+' 980 40 900 720');
      browser=(await windows()).find(w=>w.h===browser.h);
      webWindowRect=browser.rect;
      await until(()=>web.pos && web.pos.input,10000);
      // Use the browser's own accessibility document bounds to map CSS pixels to screen pixels.
      const doc=await until(async()=>{
        const r=await uia({op:'read',window:titles.web});
        return (r.items||[]).find(e=>e.type==='Document' && e.w>100);
      },10000,300);
      if(doc){
        webViewport=[doc.x-doc.w/2,doc.y-doc.h/2];
        webScale=[doc.w/web.innerWidth,doc.h/web.innerHeight];
      }
    }
  }

  const before = await windows();
  const existingNotepad = before.filter(w=>w.title.includes(path.basename(notepadFile))).map(w=>w.h);
  if (!existingNotepad.length) {
    const pre = new Set(before.map(w=>w.h));
    const proc=launch('notepad.exe',[notepadFile],{windowsHide:false});
    notepad=await until(async()=> (await windows()).find(w=>!pre.has(w.h) && w.title.includes(path.basename(notepadFile).replace('.txt',''))),10000);
    if(notepad){
      ownedHandles.add(notepad.h);
      // Windows 11 Notepad can host several windows in one process, so do not trust its whole process
      // unless this process was started by the test.
      if(proc.pid===notepad.pid) ownedPids.add(notepad.pid);
      await inspect.send('TOP '+notepad.h+' 40 790 900 240');
      notepad=(await windows()).find(w=>w.h===notepad.h);
    }
  }
}
async function stderrOf(p){ return p.failure ? p.failure.message : ''; }

const normalize = s => String(s || '').replace(/\r\n/g,'\n');
async function notepadText(){
  const r=await inspect.json('TEXT '+notepad.h);
  return {...r,text:unb64(r.text)};
}
async function clearWeb(){ webClear=true; await sleep(450); }

async function measure() {
  await test('WinForms: UIA reads common controls', async()=>{
    const r=await uia({op:'read',window:titles.form});
    assert(r.ok,r.error);
    for(const n of ['Test button','Test checkbox','Test edit','Test combo','Test list','Test tree','Test tabs'])
      assert((r.items||[]).some(e=>e.name===n || (e.name||'').includes(n)), 'Missing '+n);
  });

  await test('WinForms background: UIA button, checkbox and SetValue',async()=>{
    await formCommand({op:'clear'}); await makeBackground();
    assert((await act(titles.form,'Test button')).done,'Button has no UIA action');
    await expect(()=>state().events.includes('button'),'Button was not invoked');
    assert((await act(titles.form,'Test checkbox')).done,'Checkbox has no UIA action');
    await expect(()=>state().check,'Checkbox did not change');
    const v='UIA English سلام';
    assert((await act(titles.form,'Test edit',{set:true,text:v})).done==='value','SetValue failed');
    await expect(()=>state().edit===v,'SetValue text differs');
  });
  await test('WinForms background: posted click and WM_CHAR Unicode',async()=>{
    await formCommand({op:'clear'}); await makeBackground();
    await click(fp('Test edit'),'left',1,true);
    const t='abc سلام 123';
    await send('BGTYPE '+b64(t));
    await expect(()=>state().edit===t,'Background text differs');
  });
  await test('WinForms background: posted button click',async()=>{
    await formCommand({op:'clear'}); await makeBackground();
    await click(fp('Test button'),'left',1,true);
    await expect(()=>state().events.includes('button'),'Background button click had no effect');
  });
  await test('WinForms background: vertical scroll',async()=>{
    await makeBackground();
    const y=state().scrollY;
    await send('BGSCROLL '+fp('Test scroll').join(' ')+' 0 3');
    await expect(()=>state().scrollY>y,'Vertical scroll did not change');
  });
  await test('WinForms background: horizontal scroll',async()=>{
    await makeBackground();
    const x=state().scrollX;
    await send('BGSCROLL '+fp('Test scroll').join(' ')+' 3 0');
    await expect(()=>state().scrollX>x,'Horizontal scroll did not change');
  });

  assertPlaceholder: {
    if(notepad){
      await test('Notepad background: posted click and text',async()=>{
        await makeBackground();
        const n=await notepadText(); assert(n.h,'Notepad edit control not found');
        await click([n.x,n.y],'left',1,true);
        await send('BGTYPE '+b64('note سلام'));
        await expect(async()=>((await notepadText()).text||'').includes('note سلام'),'Notepad background text missing');
      });
      await test('Notepad background: UIA SetValue',async()=>{
        await makeBackground();
        const r=await uia({op:'read',window:notepad.title});
        const e=(r.items||[]).find(x=>x.type==='Document'||x.type==='Edit');
        assert(e,'Notepad document not found');
        const w=await uia({op:'find',window:notepad.title,id:e.id,set:true,text:'Notepad UIA'});
        assert(w.done==='value','UIA result: '+JSON.stringify(w));
        await expect(async()=>(await notepadText()).text==='Notepad UIA','Notepad UIA text differs');
      });
    } else await test('Notepad test window',async()=>{throw new Error('Could not identify a separate Notepad test window');});

    if(browser){
      await test('Browser background: posted click',async()=>{
        await clearWeb(); await makeBackground();
        await click(webPos('button'),'left',1,true);
        await expect(()=>web.events&&web.events.includes('button'),'Background web click had no effect');
      });
      await test('Browser background: posted text',async()=>{
        await clearWeb(); await makeBackground();
        await click(webPos('input'),'left',1,true);
        await send('BGTYPE '+b64('web posted'));
        await expect(()=>web.input==='web posted','Background web text missing');
      });
      await test('Browser background: UIA read, button and SetValue',async()=>{
        await clearWeb(); await makeBackground();
        assert((await act(titles.web,'Web button')).done,'No web button action');
        await expect(()=>web.events.includes('button'),'UIA web button had no effect');
        const r=await act(titles.web,'Web input',{set:true,text:'UIA web سلام'});
        assert(r.done==='value','UIA web SetValue: '+r.done);
        await expect(()=>web.input==='UIA web سلام','UIA web text differs');
      });
      await test('Browser background: vertical scroll',async()=>{
        await clearWeb(); await makeBackground();
        await send('BGSCROLL '+webPos('scroll').map(Math.round).join(' ')+' 0 3');
        await expect(()=>web.y>0,'Web vertical scroll did not change');
      });
      await test('Browser background: horizontal scroll',async()=>{
        await clearWeb(); await makeBackground();
        await send('BGSCROLL '+webPos('scroll').map(Math.round).join(' ')+' 3 0');
        await expect(()=>web.x>0,'Web horizontal scroll did not change');
      });
    } else await test('Browser test window',async()=>{throw new Error('Could not start Chrome or Edge test window');});
  }
}

async function realTests(){
  await test('WinForms: click then type English, Persian and symbols',async()=>{
    await formCommand({op:'clear'});
    await click(fp('Test edit'));
    const t='Hello سلام دنیا !@#$%^&*()_+-=[]{};\',./?';
    await type(t);
    await expect(()=>state().edit===t,'Typed text differs');
  });
  await test('WinForms: multiline typing',async()=>{
    await click(fp('Test multiline'));
    await type('line one\nخط دو\nline three');
    await expect(()=>normalize(state().multi)==='line one\nخط دو\nline three','Multiline text: '+JSON.stringify(state().multi));
  });
  await test('WinForms: clipboard copy and paste, shortcuts',async()=>{
    await formCommand({op:'clear'});
    await click(fp('Test edit'));
    await type('copy من');
    await key('ctrl+a'); await key('ctrl+c');
    await expect(async()=>unb64(await inspect.send('CLIPGET'))==='copy من','Copy failed');
    await click(fp('Test multiline'));
    await key('ctrl+v');
    await expect(()=>state().multi==='copy من','Paste failed');
    await key('ctrl+shift+f8');
    await expect(()=>state().events.includes('combo'),'Key combination not received');
  });
  await test('WinForms: left, right, middle and double click',async()=>{
    await formCommand({op:'clear'});
    const p=fp('Test pad');
    await click(p,'left'); await click(p,'middle');
    await sleep(650);
    await click(p,'left',2);
    await expect(()=>{
      const e=state().events||[];
      return e.includes('pad-down-Left')&&e.includes('pad-down-Middle')&&e.includes('pad-double');
    },'Missing click events');
    await click(p,'right');
    await expect(()=>state().events.includes('context-open'),'Context menu did not open');
    await click(fp('Context choice'));
    await expect(()=>state().events.includes('context-choice'),'Context menu choice was not selected');
  });
  await formCommand({op:'close-menus'});
  await test('WinForms: menu bar',async()=>{
    await formCommand({op:'clear'});
    await click(fp('Test menu'));
    await expect(()=>fp('Menu choice'),'Menu did not open');
    await click(fp('Menu choice'));
    await expect(()=>state().events.includes('menu'),'Menu choice was not selected');
  });
  await formCommand({op:'close-menus'});
  await test('WinForms: UIA combo box, list, tree and tabs',async()=>{
    const failures=[];
    async function one(label,fn){try{await fn();}catch(e){failures.push(label+': '+e.message);}}
    await one('list',async()=>{
      const r=await act(titles.form,'List two'); assert(r.done,'no action');
      await expect(()=>state().list==='List two','list not selected');
    });
    await one('tabs',async()=>{
      const r=await act(titles.form,'Tab two'); assert(r.done,'no action');
      await expect(()=>state().tab===1,'tab not selected');
    });
    await one('tree',async()=>{
      const r=await act(titles.form,'Tree parent'); assert(r.done,'no action');
      await expect(()=>state().treeExpanded||state().tree==='Tree parent','tree not changed');
    });
    await one('combo',async()=>{
      let r=await uia({op:'read',window:titles.form});
      let g=(r.items||[]).find(e=>e.name==='Green');
      if(!g){
        await act(titles.form,'Test combo');
        r=await uia({op:'read',window:titles.form});
        g=(r.items||[]).find(e=>e.name==='Green');
      }
      assert(g,'combo options not readable');
      const a=await uia({op:'find',window:titles.form,id:g.id});
      assert(a.done,'combo option has no action');
      await expect(()=>state().combo==='Green','combo not selected');
    });
    assert(!failures.length,failures.join('; '));
  });
  await formCommand({op:'close-menus'});
  await test('WinForms: real vertical and horizontal scroll',async()=>{
    // Reset the content by scrolling up/left first.
    const p=fp('Test scroll').join(' ');
    await send('SCROLL '+p+' 0 -20'); await send('SCROLL '+p+' -20 0');
    const x=state().scrollX,y=state().scrollY;
    await send('SCROLL '+p+' 0 3');
    await expect(()=>state().scrollY>y,'Vertical scroll did not change');
    await send('SCROLL '+p+' 3 0');
    await expect(()=>state().scrollX>x,'Horizontal scroll did not change');
  });
  await test('WinForms: real drag',async()=>{
    await formCommand({op:'clear'});
    await send('DRAG '+fp('Test pad').join(' ')+' '+fp('Test drop').join(' '));
    await expect(()=>state().events.includes('pad-drag'),'Drag not received');
  });
  await test('WinForms: small and partly off-screen window',async()=>{
    try{
      await formCommand({op:'bounds',x:-20,y:40,w:500,h:600});
      await formCommand({op:'clear'});
      await click(fp('Test edit'));
      await type('offscreen');
      await expect(()=>state().edit==='offscreen','Typing into partly off-screen window failed');
      const r=await uia({op:'read',window:titles.form});
      assert(r.ok&&(r.items||[]).some(e=>e.name==='Test edit'),'Could not read small window');
    }finally{await formCommand({op:'bounds',x:40,y:40,w:916,h:689});}
  });

  if(notepad){
    await test('Notepad: click then type Unicode and multiline text',async()=>{
      const n=await notepadText();
      await click([n.x,n.y]);
      await key('ctrl+a');
      await type('Notepad test\nسلام');
      await expect(async()=>normalize((await notepadText()).text)==='Notepad test\nسلام','Notepad text differs: '+JSON.stringify((await notepadText()).text));
    });
  }
  if(browser){
    await test('Browser: click then type Unicode and multiline text',async()=>{
      await clearWeb();
      await click(webPos('input'));
      await type('Web hello سلام 123!@#');
      await expect(()=>web.input==='Web hello سلام 123!@#','Web input differs');
      await click(webPos('text'));
      await type('first\nدوم');
      await expect(()=>web.text==='first\nدوم','Web multiline differs: '+JSON.stringify(web.text));
    });
    await test('Browser: clipboard and key combination',async()=>{
      await click(webPos('input'));
      await inspect.send('CLIPSET '+b64('pasted وب'));
      await key('ctrl+a'); await key('ctrl+v');
      await expect(()=>web.input==='pasted وب','Web paste failed');
      await key('ctrl+shift+f8');
      await expect(()=>web.events.includes('combo'),'Web key combination missing');
    });
    await test('Browser: right, middle and double click',async()=>{
      await clearWeb();
      const p=webPos('pad');
      await click(p,'middle'); await click(p,'right'); await click(p,'left',2);
      await expect(()=>['mouseup-1','contextmenu-2','dblclick-0'].every(e=>(web.events||[]).includes(e)),'Missing browser click events');
    });
    await test('Browser: real vertical and horizontal scroll',async()=>{
      await clearWeb();
      const p=webPos('scroll').map(Math.round).join(' ');
      await send('SCROLL '+p+' 0 3');
      await expect(()=>web.y>0,'Vertical scroll did not change');
      await send('SCROLL '+p+' 3 0');
      await expect(()=>web.x>0,'Horizontal scroll did not change');
    });
    await test('Browser: HTML drag and drop',async()=>{
      await clearWeb();
      await send('DRAG '+webPos('pad').map(Math.round).join(' ')+' '+webPos('drop').map(Math.round).join(' '));
      await expect(()=>web.events.includes('drop'),'Drop not received');
    });
    await test('Browser: UIA checkbox',async()=>{
      const before=web.check;
      const r=await act(titles.web,'Web checkbox');
      assert(r.done,'Checkbox has no UIA action');
      await expect(()=>web.check!==before,'Web checkbox did not change');
    });
  }
  await test('Dialog: message box',async()=>{
    await click(fp('Show message'));
    const title=titles.form+' message';
    const w=await findWindow(title); assert(w,'Message box did not open');
    const r=await act(title,'OK',{},'Button');
    if(!r.done) await click([r.element.x,r.element.y]);
    await expect(()=>state().message==='closed','Message box did not close');
  });
  for(const kind of ['open','save']){
    await test('Dialog: file '+kind+' picker with a typed path',async()=>{
      // The previous dialog must be fully gone before the form accepts another click.
      await until(async()=>!(await windows()).some(w=>w.h!==formWindow.h && w.title.includes(titles.form) && w.cls==='#32770'),5000);
      await sleep(300);
      await click(fp(kind==='open'?'Show file picker':'Show save picker'));
      const title=titles.form+' '+kind;
      const w=await findWindow(title);
      if(!w){
        const seen=(await windows()).filter(owned).map(x=>x.cls+':'+x.title).join(', ');
        throw new Error('File picker did not open. Test windows: '+seen+' | form events='+JSON.stringify(state().events||[]));
      }
      await sleep(700);
      const r=await uia({op:'read',window:title});
      const edits=(r.items||[]).filter(e=>e.type==='Edit');
      const e=edits.find(x=>/file name|نام فایل/i.test(x.name||'')) || edits[edits.length-1];
      assert(e,'File name field not found: '+(r.items||[]).map(x=>x.type+':'+x.name).join(', ').slice(0,800));
      const target=kind==='open'?pickFile:saveFile;
      await click([e.x,e.y]);
      await key('ctrl+a');
      await type(target);
      await key('enter');
      await expect(()=>kind==='open'?state().picked===target:state().saved===target,'File picker did not return the path: '+(kind==='open'?state().picked:state().saved),4000);
    });
  }
}

async function windowCommand(action, target, coords = [0,0,0,0]) {
  const out = await input.send('WINDOW ' + action + ' ' + coords.map(Math.round).join(',') + ' ' + b64(target));
  if (out.startsWith('ERR')) throw new Error(out);
  if (out === 'CLOSED') return 'closed';
  const p = out.split(',');
  return { id:p[0], x:+p[1], y:+p[2], w:+p[3], h:+p[4], state:p[5], title:unb64(p[7]), process:unb64(p[8]) };
}

let known = [];
async function extendedTests() {
  const target='id:'+formWindow.h;
  await test('Windows: list includes minimized windows; restore and switch',async()=>{
    try {
      await windowCommand('minimize',target);
      await expect(()=>state().windowState==='Minimized','Window was not minimized');
      const list=(await input.send('WINDOWS')).split(';').map(x=>x.split(','));
      const found=list.find(x=>x[0]===String(formWindow.h));
      assert(found && found[5]==='minimized','Minimized test window missing from list');
      const restored=await windowCommand('switch',target);
      await expect(()=>state().windowState==='Normal','Window was not restored');
      assert(restored.state==='normal','Unexpected state '+restored.state);
    } finally {
      await windowCommand('restore',target);
      await restoreTop();
    }
  });

  await test('Windows: move, resize, maximize and large or tiny bounds',async()=>{
    try {
      let w=await windowCommand('bounds',target,[80,90,700,500]);
      await sleep(250);
      w=await windowCommand('info',target);
      assert(Math.abs(w.x-80)<=16&&Math.abs(w.y-90)<=16&&Math.abs(w.w-700)<=16&&Math.abs(w.h-500)<=16,'Bounds: '+JSON.stringify(w));
      w=await windowCommand('move',target,[120,100,0,0]);
      assert(Math.abs(w.x-120)<=16&&Math.abs(w.y-100)<=16&&Math.abs(w.w-700)<=24,'Move: '+JSON.stringify(w));
      w=await windowCommand('resize',target,[0,0,10,10]);
      assert(w.w>=90&&w.h>=70,'Tiny size was not clamped: '+JSON.stringify(w));
      w=await windowCommand('bounds',target,[-100,20,2400,1400]);
      // Windows limits a normal window to the maximum tracking size of the desktop.
      assert(w.w>=1900&&w.h>=1000&&Math.abs(w.x+100)<=16&&Math.abs(w.y-20)<=16,'Large bounds: '+JSON.stringify(w));
      w=await windowCommand('restore',target);
      await windowCommand('bounds',target,[40,40,916,689]);
      w=await windowCommand('maximize',target);
      await expect(async()=> (await windowCommand('info',target)).state==='maximized','Did not maximize');
      await windowCommand('restore',target);
      await expect(async()=> (await windowCommand('info',target)).state==='normal','Did not restore from maximized');
    } finally {
      await windowCommand('restore',target);
      await windowCommand('bounds',target,[40,40,916,689]);
      await restoreTop();
    }
  });

  await test('Windows: foreground changes do not change the window under a point',async()=>{
    await makeBackground();
    const p=fp('Test edit');
    const out=await input.send('WINDOWAT '+p[0]+' '+p[1]);
    assert(out.split(',')[0]===String(formWindow.h),'Unexpected window under point: '+out);
  });

  await test('Keyboard routing: click the background target, then type',async()=>{
    await formCommand({op:'clear'});
    const p=fp('Test edit');
    const tracked=await input.send('TRACK '+p[0]+' '+p[1]+' '+formWindow.h);
    assert(tracked==='OK',tracked);
    // Click the cover from a separate helper, as if something outside the agent changed the foreground.
    const other=helper(path.join(root,'electron','win-input.ps1'),true);
    try{
      const q=[cover.rect[0]+70,cover.rect[1]+55];
      await guardPoint(q[0],q[1]);
      assert(await other.send('CLICK '+q[0]+' '+q[1]+' left 1')==='OK','Could not click the cover');
      await sleep(250);
    }finally{other.process.stdin.write('QUIT'+String.fromCharCode(10));}
    const route=await input.send('KROUTE');
    const m=/^click (-?\d+) (-?\d+)$/.exec(route);
    if(!m){
      const fg=decodeWindow(await inspect.json('FG'));
      throw new Error('Expected a click on the target, got '+route+'; form='+formWindow.h+'; cover='+cover.h+'; foreground='+fg.root+' '+fg.title);
    }
    await click([+m[1],+m[2]]);
    await type('routed');
    await expect(()=>state().edit==='routed','Routed typing failed');
    assert(await input.send('KROUTE')==='current','Typing target should now be current');
  });

  await test('Wait: delayed element appears',async()=>{
    await formCommand({op:'delay'});
    const start=Date.now();
    let found=false;
    while(Date.now()-start<10000){
      const r=await uia({op:'read',window:titles.form,depth:3,max:100});
      if((r.items||[]).some(e=>e.name==='Loaded')){found=true;break;}
      await sleep(300);
    }
    assert(found,'Delayed status did not appear');
    return 'detected after '+((Date.now()-start)/1000).toFixed(1)+' s';
  });

  await test('Launch: application by name and URL argument',async()=>{
    const source=fs.readFileSync(path.join(root,'electron','windowsLaunch.ts'),'utf8');
    const m=/export const windowsLaunchScript = (".*");/.exec(source);
    assert(m,'Launcher script not found');
    const script=JSON.parse(m[1]);
    const name='autonomous-launch-test-'+id;
    const output=path.join(dir,'launch-output.txt');
    const exe=path.join(dir,name+'.exe');
    const cs='using System;using System.IO;public static class LaunchTarget{public static void Main(string[] args){File.WriteAllText(Environment.GetEnvironmentVariable("EA_TEST_OUTPUT") ?? "", "launched "+(args.Length>0?args[0]:""));}}';
    const c=require('child_process').spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "Add-Type -TypeDefinition $env:EA_TEST_CS -OutputAssembly $env:EA_TEST_EXE -OutputType WindowsApplication"],
      {windowsHide:true,encoding:'utf8',env:{...process.env,EA_TEST_CS:cs,EA_TEST_EXE:exe}});
    assert(fs.existsSync(exe),'Could not build launch test app: '+c.stderr);
    process.env.EA_TEST_OUTPUT=output;
    const run=(target,url)=>new Promise((resolve,reject)=>{
      const env={...process.env,EA_OPEN_TARGET:target,EA_OPEN_URL:url||''};
      const pathKey=Object.keys(env).find(k=>k.toLowerCase()==='path')||'PATH';
      env[pathKey]=dir+';'+env[pathKey];
      const p=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:EA_TEST_SCRIPT)); Invoke-Expression $s"],
        {windowsHide:true,env:{...env,EA_TEST_SCRIPT:b64(script)}});
      let err='';p.stderr.on('data',d=>err+=d);
      const timer=setTimeout(()=>p.kill(),20000);
      p.on('error',reject);
      p.on('close',code=>{clearTimeout(timer);resolve({code,err});});
    });
    let r=await run(name,'https://example.com/?a=1&b=2');
    assert(r.code===0,'Launch failed: '+r.err);
    await expect(()=>fs.existsSync(output)&&fs.readFileSync(output,'utf8').includes('https://example.com/?a=1&b=2'),'Launched app did not receive the URL',5000);
    r=await run('autonomous-nonexistent-app-'+id,'');
    assert(r.code!==0&&r.err.trim(),'Missing app should return an error');
  });

  await test('Errors: invalid window and invalid key return actionable failures',async()=>{
    let message='';
    try { await windowCommand('switch','Autonomous nonexistent window '+id); } catch(e){message=e.message;}
    assert(/No open window matches/.test(message),'Unexpected error: '+message);
    await click(fp('Test edit'));
    await key('ctrl+shift');
    message='';
    try { await key('not-a-real-key'); } catch(e){message=e.message;}
    assert(message.includes('ERR'),'Invalid key was accepted');
    const keys=await inspect.json('KEYS');
    assert(!keys.length,'Keys left pressed: '+JSON.stringify(keys));
    const desk=await input.send('DESKTOP');
    assert(desk==='OK','Desktop check: '+desk);
  });

  await test('Browser: UIA selects web dropdown and reads page',async()=>{
    assert(browser,'Browser test window did not start');
    const r=await uia({op:'read',window:titles.web,depth:20,max:400});
    assert(r.ok,r.error);
    assert((r.items||[]).some(e=>e.name==='Web input'),'Web input not found');
    const select=(r.items||[]).find(e=>e.type==='ComboBox'&&e.name==='Web select');
    assert(select,'Web dropdown not found');
  });

  await test('Element ids are unique',async()=>{
    const r=await uia({op:'read',window:titles.form});
    assert(r.ok,r.error);
    const ids=(r.items||[]).map(e=>e.id);
    assert(new Set(ids).size===ids.length,'Duplicate element ids');
  });

  known = (await windows()).filter(owned);
  await require('./tools.cjs')({
    root,dir,test,assert,expect,state,fp,titles,formWindow,windows,guardPoint,guardForeground,
    makeBackground,sleep,input,formCommand,owned,
    knownWindows:()=>known,
    register:(h,pid)=>{
      ownedHandles.add(h);ownedPids.add(pid);
      if(!known.some(w=>w.h===h))known.push({h:h,root:h,owner:0,pid:pid,title:'',cls:''});
    },
    restoreForm:async()=>{
      await windowCommand('bounds','id:'+formWindow.h,[40,40,916,689]);
      await restoreTop();
      known=await windows();
    }
  });

  await test('Windows: close only a test window',async()=>{
    const result=await windowCommand('close','id:'+cover.h);
    await sleep(300);
    assert(!(await windows()).some(w=>w.h===cover.h),'Test cover window did not close: '+JSON.stringify(result));
  });
}

async function restoreTop() {
  await inspect.send('TOP '+formWindow.h+' '+(state().window||[40,40,916,689]).join(' '));
  formWindow=(await windows()).find(w=>w.h===formWindow.h)||formWindow;
  if(browser) await inspect.send('TOP '+browser.h+' 980 40 900 720');
}


let cleaning = false;
async function cleanup(){
  if(cleaning)return;
  cleaning=true;
  try{
    if(input){
      await Promise.race([input.send('RELEASE'),sleep(2000)]);
      if(originalCursor && /^-?\d+ -?\d+$/.test(originalCursor)) await Promise.race([input.send('SETPOS '+originalCursor),sleep(2000)]);
    }
    if(inspect && clipboardSaved) await Promise.race([inspect.send('CLIPRESTORE'),sleep(2000)]);
  }catch{}
  for(const p of children){
    try{
      if(p.pid && p.exitCode===null){
        if(p===input?.process || p===inspect?.process){p.stdin.write('QUIT\n');p.kill();}
        else if(notepad && p.spawnfile==='notepad.exe' && p.pid!==notepad.pid){
          // The launcher exited or handed the file to another process.
        } else {
          require('child_process').spawnSync('taskkill',['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
        }
      }
    }catch{}
  }
  if(notepad){
    try{
      // Close only the test document's window. Discarding its temporary text avoids a save prompt.
      const w=(await new Promise(resolve=>{
        const script="Add-Type -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool PostMessage(System.IntPtr h,uint m,System.IntPtr w,System.IntPtr l); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(System.IntPtr h,out uint p);' -Name W -Namespace C; "+
          "$h=[IntPtr]"+notepad.h+"; $p=0; [void][C.W]::GetWindowThreadProcessId($h,[ref]$p); "+
          "if($p -eq "+notepad.pid+"){ [void][C.W]::PostMessage($h,0x0010,[IntPtr]::Zero,[IntPtr]::Zero) }";
        const c=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,stdio:'ignore'});
        c.on('close',resolve);c.on('error',resolve);
      }));
      void w;
    }catch{}
  }
  if(server){try{server.closeAllConnections();server.close();}catch{}}
  await sleep(300);
  try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:200});}catch{}
}

async function main(){
  try{
    await start();
    if(!process.argv.includes('--extended-only')){
      await measure();
      if(!process.argv.includes('--quick')) await realTests();
    }
    await extendedTests();
    await test('No mouse buttons or modifier keys left pressed',async()=>{
      const keys=await inspect.json('KEYS');
      assert(!keys.length,'Still pressed virtual keys: '+JSON.stringify(keys));
    });
  }catch(e){
    await test('Self-test setup and execution',async()=>{throw e;});
  }finally{
    await cleanup();
  }
  const failed=results.filter(r=>r.status==='FAIL');
  console.log('\n| Test | Result | Details |\n|---|---|---|');
  for(const r of results)console.log('| '+r.name+' | '+r.status+' | '+r.detail.replace(/[\r\n|]+/g,' ').slice(0,220)+' |');
  console.log('\n'+(results.length-failed.length)+'/'+results.length+' passed');
  const out=process.argv.indexOf('--json');
  if(out>=0&&process.argv[out+1])fs.writeFileSync(process.argv[out+1],JSON.stringify(results,null,2));
  process.exit(failed.length?1:0);
}
process.on('SIGINT',async()=>{await cleanup();process.exit(130);});
main();
