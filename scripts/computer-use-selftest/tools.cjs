// Exercises the app's TypeScript computer tools with the real Windows helpers and a mocked Electron shell.
const fs=require('fs'),path=require('path'),cp=require('child_process'),{createRequire}=require('module');

module.exports=async function toolTests(ctx){
 const {root,dir,test,assert,expect,state,fp,titles,formWindow,windows,guardPoint,guardForeground,makeBackground,sleep,input}=ctx;
 let esbuild;
 for(const base of [root,process.env.AUTONOMOUS_TEST_MODULES].filter(Boolean)){
   try{esbuild=createRequire(path.join(base,'package.json'))('esbuild');break;}catch{}
 }
 await test('Tools: build the app computer tools',async()=>{
   assert(esbuild,'esbuild was not found. Install the project dependencies or set AUTONOMOUS_TEST_MODULES to the project folder.');
 });
 if(!esbuild)return;

 const screenSize=(await input.send('SCREEN')).split(' ').map(Number);
 let scale=1.5, failCapture=0, captureFails=false, openedUrl='';
 let primary,secondary;
 function displays(){
   const d=(id,x)=>({id,scaleFactor:scale,bounds:{x:Math.round(x/scale),y:0,width:Math.round(screenSize[0]/scale),height:Math.round(screenSize[1]/scale)},
     size:{width:Math.round(screenSize[0]/scale),height:Math.round(screenSize[1]/scale)}});
   primary=d(1,0);secondary=d(2,-screenSize[0]);
   primary.workArea=primary.bounds;secondary.workArea=secondary.bounds;
 }
 displays();
 function image(w,h,color=0){
   let bm=null;
   return {isEmpty:()=>false,getSize:()=>({width:w,height:h}),resize:o=>image(o.width,o.height,color),
     toBitmap:()=>bm||(bm=Buffer.alloc(w*h*4,color)),toJPEG:()=>Buffer.from('test')};
 }
 let clip='';
 // Bridge the mocked Electron clipboard to the Windows clipboard; the self-test restores it afterwards.
 let realClipboard=false;
 function systemClip(value){
   const script=value===undefined
     ? "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; [Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([System.Windows.Forms.Clipboard]::GetText())))"
     : "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::SetText([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:EA_CLIP)))";
   const out=cp.execFileSync('powershell.exe',['-NoProfile','-STA','-NonInteractive','-Command',script],
     {windowsHide:true,encoding:'utf8',env:{...process.env,EA_CLIP:value===undefined?'':Buffer.from(value,'utf8').toString('base64')}});
   return value===undefined?Buffer.from(out.trim(),'base64').toString('utf8'):'';
 }
 global.__eaSelftestElectron={
   screen:{
     getPrimaryDisplay:()=>primary,getAllDisplays:()=>[primary,secondary],
     dipToScreenPoint:p=>{
       if(p.x<0)return {x:Math.round(p.x*scale),y:Math.round(p.y*scale)};
       return {x:Math.round(p.x*scale),y:Math.round(p.y*scale)};
     },
     screenToDipPoint:p=>({x:p.x/scale,y:p.y/scale}),
     getDisplayNearestPoint:()=>primary,getCursorScreenPoint:()=>({x:0,y:0}),
     on(){},removeListener(){}
   },
   desktopCapturer:{getSources:async()=>{
     if(captureFails)throw new Error('Simulated capture failure');
     if(failCapture>0){failCapture--;throw new Error('Simulated transient capture failure');}
     return [primary,secondary].map(d=>({display_id:String(d.id),thumbnail:image(64,36,state().delayed==='Loaded'?200:0)}));
   }},
   nativeImage:{createFromBitmap:(b,o)=>image(o.width,o.height)},
   clipboard:{readText:()=>realClipboard?systemClip():clip,writeText:t=>{clip=t;if(realClipboard)systemClip(t);}},
   shell:{openExternal:async url=>{openedUrl=url;}},
   BrowserWindow:{getFocusedWindow:()=>null,getAllWindows:()=>[]}
 };

 const outfile=path.join(dir,'tools-bundle.cjs');
 await esbuild.build({
   stdin:{contents:"export * from './electron/computerUse'; export * from './electron/computerTools'; export * from './electron/uiaTools'; export * from './electron/unifiedComputer'; export * from './electron/agentPrompt';",resolveDir:root,loader:'ts'},
   nodePaths:[path.join(root,'node_modules'),...(process.env.AUTONOMOUS_TEST_MODULES?[path.join(process.env.AUTONOMOUS_TEST_MODULES,'node_modules')]:[])], bundle:true,platform:'node',format:'cjs',outfile,absWorkingDir:root,logLevel:'silent',packages:'bundle',
   plugins:[{name:'mock',setup(build){
     build.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'mock'}));
     build.onResolve({filter:/^lodash-es$/},()=>{
       for(const base of [root,process.env.AUTONOMOUS_TEST_MODULES].filter(Boolean)){
         const file=path.join(base,'node_modules','lodash-es','lodash.js');
         if(fs.existsSync(file))return {path:file};
       }
       return undefined;
     });
     build.onResolve({filter:/virtualCursor$/},()=>({path:'cursor',namespace:'mock'}));
     build.onLoad({filter:/.*/,namespace:'mock'},args=>{
       if(args.path==='electron')return {contents:'module.exports = global.__eaSelftestElectron;',loader:'js'};
       return {contents:'export function showVirtualCursor(){}; export function showTargetHighlight(){}; export function destroyVirtualCursor(){}; export async function withoutVirtualCursor(fn){return fn();}',loader:'js'};
     });
   }}]
 });

 const original=cp.spawn;
 let extraHook=null;
 const spawned=[];
 const ownedWindow=async sel=>{
   if(!sel)return false;
   const list=await windows();
   return list.some(w=>ctx.owned(w)&&(sel==='id:'+w.h || (!sel.startsWith('id:')&&w.title.includes(sel))));
 };
 cp.spawn=function(exe,args,opts){
   const child=original.apply(this,arguments);
   spawned.push(child);
   if(Array.isArray(args)&&args.some(a=>String(a).endsWith('win-input.ps1'))){
     const write=child.stdin.write.bind(child.stdin);
     let chain=Promise.resolve();
     child.stdin.write=function(data,...rest){
       chain=chain.then(async()=>{
         const text=String(data);
         const p=text.trim().split(' ');
         const cmd=p[0];
         try{
           if(extraHook)await extraHook(cmd);
           if(['CLICK','BGCLICK','MOVE','BGMOVE','SCROLL','BGSCROLL'].includes(cmd))await guardPoint(+p[1],+p[2]);
           if(cmd==='DRAG'||cmd==='BGDRAG'){await guardPoint(+p[1],+p[2]);await guardPoint(+p[3],+p[4]);}
           if(cmd==='PATH')throw new Error('Path input is not used in this test');
           if(cmd==='TYPE'||cmd==='KEY')await guardForeground();
           if(cmd==='BGTYPE'||cmd==='BGKEY')await guardForeground();
           if(cmd==='REVEAL'){
             if(!(await ownedWindow('id:'+p[1])))throw new Error('Skipped for safety: window not created by this test');
           }
           if(cmd==='WINDOW'){
             const target=Buffer.from(p.slice(3).join(' '),'base64').toString('utf8');
             if(!(await ownedWindow(target)))throw new Error('Skipped for safety: window not created by this test');
           }
           write(data,...rest);
         }catch(e){
           child.stdout.emit('data',Buffer.from('ERR '+e.message.replace(/[\r\n]+/g,' ')+String.fromCharCode(10)));
         }
       }).catch(()=>{});
       return true;
     };
   } else if(Array.isArray(args)&&args.some(a=>String(a).endsWith('win-uia.ps1'))){
     // Actions through accessibility must target a window created by this test.
     try{
       const req=JSON.parse(opts.env.EA_UIA_REQUEST);
       if(req.op==='find'){
         const target=req.window|| (req.targetHandle?'id:'+req.targetHandle:'');
         const allowed=ctx.knownWindows().some(w=>target==='id:'+w.h||(!target.startsWith('id:')&&target&&w.title.includes(target)));
         if(!allowed){child.kill();}
       }
     }catch{child.kill();}
   }
   return child;
 };

 const previous=process.cwd();
 let app;
 try{
   process.chdir(root);
   process.resourcesPath=process.resourcesPath||root;
   app=require(outfile);
   app.setComputerUseSessionWanted(true);
   app.setInputMode('auto');
   const started=await app.startComputerUse();
   assert(started.ok,started.error||'Could not start computer use');
   const signal=new AbortController().signal;
   const context={noVision:false};
   const run=(name,args={})=>isUia(name)?app.executeUiaTool(name,args,signal):app.executeComputerTool(name,args,signal,context);
   const isUia=n=>['computer_read_screen','computer_click_element','computer_set_text'].includes(n);
   const ok=async(name,args)=>{const r=await run(name,args);assert(r.ok,name+': '+r.output);return r;};
   const img=async p=>{
     const g=await app.computerGeometry();
     return {x:Math.round((p[0]-g.originX)*g.imgW/g.physW),y:Math.round((p[1]-g.originY)*g.imgH/g.physH)};
   };
   const form='id:'+formWindow.h;

   await test('Tools: click and type in one call while another test window is in front',async()=>{
     await ctx.formCommand({op:'clear'});
     await makeBackground();
     await ok('computer_type',{...await img(fp('Test edit')),text:'Direct سلام'});
     await expect(()=>state().edit==='Direct سلام','Typed text differs: '+state().edit);
     await ok('computer_type',{...await img(fp('Test edit')),text:'replacement',clear:true});
     await expect(()=>state().edit==='replacement','Replacement text differs: '+state().edit);
   });

   await test('Tools: snapshot remains valid when only the foreground changes',async()=>{
     await ctx.formCommand({op:'clear'});
     await ok('computer_window',{action:'switch',window:form});
     const shot=await ok('computer_screenshot',{reason:'test'});
     const sid=/snapshot_id: (s[0-9]+)/.exec(shot.output)?.[1];
     assert(sid,shot.output);
     const p=await img(fp('Test button'));
     await makeBackground();
     await ok('computer_click',{...p,snapshot_id:sid});
     await expect(()=>state().events.includes('button'),'Click after foreground change failed');
     await ok('computer_window',{action:'move',window:form,x:60,y:60});
     const stale=await run('computer_click',{...p,snapshot_id:sid});
     assert(!stale.ok&&/moved/.test(stale.output),'Moved window was not rejected: '+stale.output);
     await ctx.restoreForm();
   });

   await test('Tools: DPI scaling at 100%, 125% and 150%, and second display',async()=>{
     try{
       for(const value of [1,1.25,1.5]){
         scale=value;displays();app.selectDisplay(1);
         const g=await app.computerGeometry();
         assert(g.physW===screenSize[0]&&g.physH===screenSize[1]&&g.originX===0,'Wrong geometry at '+value+': '+JSON.stringify(g));
         await ctx.formCommand({op:'clear'});
         await ok('computer_click',await img(fp('Test button')));
         await expect(()=>state().events.includes('button'),'Misplaced click at '+value);
         await sleep(550);
       }
       await ok('computer_screenshot',{reason:'test',display:2});
       const g=await app.computerGeometry();
       assert(g.originX<0&&g.displayId===2,'Second display not selected: '+JSON.stringify(g));
       await ok('computer_read_screen',{window:form,query:'Test button',depth:3});
       const back=await app.computerGeometry();
       assert(back.displayId===1,'Reading the window did not return to its display');
     }finally{scale=1.5;displays();app.selectDisplay(1);}
   });

   await test('Tools: accessibility read and actions on form and browser',async()=>{
     await ctx.formCommand({op:'clear'});
     const r=await ok('computer_read_screen',{window:titles.form});
     const line=r.output.split(String.fromCharCode(10)).find(l=>l.includes('Button "Test button"'));
     const m=line ? [line,line.slice(line.indexOf('[')+1,line.indexOf(']'))] : null;
     assert(m,'Button id missing: '+r.output.slice(0,800));
     await ok('computer_click_element',{id:m[1]});
     await expect(()=>state().events.includes('button'),'Element click failed');
     await ok('computer_set_text',{window:titles.form,name:'Test edit',text:'Tool UIA'});
     await expect(()=>state().edit==='Tool UIA','Element text differs');
     const web=await ok('computer_read_screen',{window:titles.web,query:'Web input'});
     assert(web.output.includes('Web input'),web.output);
     const summary=await app.foregroundSummary(signal);
     assert(summary.includes(titles.web)&&!summary.includes('Foreground window'),summary);
   });

   await test('Tools: conditional waiting for an element, window and visual change',async()=>{
     await ctx.formCommand({op:'delay'});
     const r=await ok('computer_wait',{element:'Loaded',window:form,timeout:12});
     assert(r.output.startsWith('Wait condition met'),r.output);
     const w=await ok('computer_wait',{window:titles.form,timeout:2});
     assert(w.output.startsWith('Wait condition met'),w.output);
     await ctx.formCommand({op:'delay'});
     await sleep(1200);
     await ctx.formCommand({op:'delay'});
     const visual=await ok('computer_wait',{until:'change',timeout:5});
     assert(visual.output.startsWith('Wait condition met'),visual.output);
     const t=await ok('computer_wait',{window:'Autonomous nonexistent '+process.pid,timeout:0.3});
     assert(/timed out/.test(t.output),t.output);
   });

   await test('Tools: clipboard and opening a URL',async()=>{
     await ctx.formCommand({op:'clear'});
     realClipboard=true;
     await ok('computer_clipboard',{action:'write',text:'clipboard سلام'});
     const r=await ok('computer_clipboard',{action:'read'});
     assert(r.output.includes('clipboard سلام'),r.output);
     await ok('computer_clipboard',{action:'paste',...await img(fp('Test edit'))});
     await expect(()=>state().edit==='clipboard سلام','The pasted text differs from the test clipboard text');
     await ok('computer_open',{target:'www.example.com'});
     assert(openedUrl==='https://www.example.com','URL passed to the browser: '+openedUrl);
   });

   await (async()=>{
     const title='Autonomous selftest extra '+process.pid;
     let fixture=null;
     const extra=()=>{try{return JSON.parse(fs.readFileSync(path.join(dir,'extra-state.json'),'utf8').replace(/^\uFEFF/,''));}catch{return {};}};
     const untilExtra=async(fn,ms=8000)=>{const end=Date.now()+ms;do{if(await fn())return true;await sleep(120);}while(Date.now()<end);return false;};
     const setExtra=async(c)=>{
       fs.writeFileSync(path.join(dir,'extra-command.txt'),c);
       assert(await untilExtra(()=>!fs.existsSync(path.join(dir,'extra-command.txt'))), 'Extra fixture did not process '+c);
       await sleep(180);
     };
     try{
       fixture=original('powershell.exe',['-NoProfile','-NoLogo','-NonInteractive','-ExecutionPolicy','Bypass','-STA','-File',path.join(__dirname,'extra.ps1'),'-Dir',dir,'-Title',title],{windowsHide:false,stdio:['pipe','pipe','pipe']});
       let fixtureError='';
       fixture.stderr.on('data',d=>fixtureError+=d.toString());
       const ready=await untilExtra(async()=>{
         const e=extra();
         return e.editor && (await windows()).some(w=>w.h===e.editor);
       });
       if(ready){ctx.register(extra().editor,fixture.pid);}

       const requireFixture=()=>assert(ready,'Extra test window did not start: '+fixtureError);
       const editorPoint=()=>[400,880];

       await test('Tools: switch and activate steps in batches continue to click and type',async()=>{
         requireFixture();
         await ctx.restoreForm();
         await setExtra('editor');
         await ctx.formCommand({op:'clear'});
         await makeBackground();
         const p=await img(fp('Test edit'));
         const a=await ok('computer_actions',{actions:[
           {action:'window',action_type:'switch',window:form},
           {action:'switch',window:form},
           {action:'activate',window:form},
           {action:'click',...p},
           {action:'type',text:'batch one'}
         ]});
         await expect(()=>state().edit==='batch one','Actions batch did not type: '+a.output);
         await ok('computer_batch',{steps:[
           {tool:'computer_window',args:{action:'activate',window:form}},
           {action:'focus',window:form},
           {tool:'computer_click',args:p},
           {tool:'computer_type',args:{text:' batch two',clear:true}}
         ]});
         await expect(()=>state().edit===' batch two'||state().edit.trim()==='batch two','Batch did not type');

         await ok('computer_window',{action:'minimize',window:form});
         await expect(()=>state().windowState==='Minimized','Form was not minimized');
         const minimized=await ok('computer_actions',{actions:[{action:'switch',window:form}]});
         await expect(()=>state().windowState==='Normal','Minimized window was not restored: '+minimized.output);
         await ctx.restoreForm();
       });

       await test('Tools: click and type across two windows without switching',async()=>{
         requireFixture();
         await ctx.restoreForm();
         await setExtra('editor');
         await ctx.formCommand({op:'clear'});
         const a=await img(fp('Test edit'));
         const b=await img(editorPoint());
         const r=await ok('computer_actions',{actions:[
           {action:'click',...a},{action:'type',text:'first window'},
           {action:'click',...b},{action:'type',text:'second window'},
           {action:'click',...a},{action:'type',text:' again'}
         ]});
         await expect(()=>state().edit==='first window again','First window text: '+JSON.stringify(state().edit)+' '+r.output);
         await expect(()=>extra().editorText==='second window','Second window text: '+JSON.stringify(extra().editorText)+' '+r.output);
         assert(r.output.includes('Input went to "'+titles.form+'"'),'Missing receiving window: '+r.output);
         assert(r.output.includes('Input went to "'+title+' editor"'),'Missing second receiving window: '+r.output);
       });

       await test('Tools: canvas-only window falls back to visual clicks and drags',async()=>{
         requireFixture();
         await setExtra('canvas');
         const e=extra();
         assert(await untilExtra(()=>extra().visible),'Canvas did not appear');
         ctx.register(e.canvas,fixture.pid);
         const id='id:'+e.canvas;
         const r=await ok('computer_read_screen',{window:id});
         assert(/draws its own content/.test(r.output)&&/computer_screenshot/.test(r.output),r.output);
         const shot=await ok('computer_screenshot',{reason:'canvas'});
         const sid=/snapshot_id: (s[0-9]+)/.exec(shot.output)?.[1];
         const p=await img([135,875]);
         const q=await img([600,900]);
         const c=await ok('computer_click',{...p,snapshot_id:sid});
         await expect(()=>extra().clicks===1,'Canvas click missing: '+c.output);
         assert(c.output.includes('Input went to "'+title+' canvas"'),c.output);
         assert(/Delta from requested:/.test(c.output)&&/screen \(/.test(c.output),c.output);
         assert(/Give coordinates in IMAGE pixels; the tool converts\./.test(shot.output),shot.output);
         const d=await ok('computer_drag',{x1:p.x,y1:p.y,x2:q.x,y2:q.y,snapshot_id:sid});
         await expect(()=>extra().drags===1,'Canvas drag missing: '+d.output);
         await ok('computer_click',p);
         await ok('computer_type',{text:'canvas'});
         await expect(()=>extra().canvasText==='canvas','Canvas text differs: '+JSON.stringify(extra().canvasText));
         await setExtra('editor');
       });

       await test('Tools: another window taking foreground between click and typing',async()=>{
         requireFixture();
         await ctx.restoreForm();
         await ctx.formCommand({op:'clear'});
         const p=await img(fp('Test edit'));
         const shot=await ok('computer_screenshot',{reason:'foreground test'});
         const sid=/snapshot_id: (s[0-9]+)/.exec(shot.output)?.[1];
         let grabbed=false;
         extraHook=async cmd=>{
           if(cmd==='KROUTE'&&!grabbed){
             grabbed=true;
             await makeBackground();
           }
         };
         try{
           const r=await ok('computer_actions',{actions:[
             {action:'click',...p,snapshot_id:sid},
             {action:'type',text:'still the target'}
           ]});
           assert(grabbed,'The foreground-changing hook did not run');
           await expect(()=>state().edit==='still the target','Typing did not return to the clicked window: '+r.output);
           assert(!String(extra().editorText||'').includes('still the target'),'Text went to another window');
         }finally{extraHook=null;}
       });
     }finally{
       extraHook=null;
       try{if(fixture&&fixture.exitCode===null)fixture.kill();}catch{}
       try{await ctx.restoreForm();}catch{}
     }
   })();

   await test('Tools: unified computer, window and read_ui tools',async()=>{
     const pub=async(name,args,allowNoChange=false)=>{
       const r=await app.executeUnifiedComputerTool(name,args,signal,context);
       assert(r.ok || (allowNoChange && /No visible change/.test(r.output)),name+' '+JSON.stringify(args)+': '+r.output);
       assert(r.modelImage,'No screenshot returned by '+name+' '+JSON.stringify(args)+': '+r.output);
       return r;
     };
     const publicNames=app.chatToolDefinitions(false,true).filter(t=>app.PUBLIC_COMPUTER_TOOL_NAMES.includes(t.function.name)).map(t=>t.function.name).join(',');
     assert(publicNames==='computer,window,read_ui','Unexpected public computer tools: '+publicNames);
     assert(!app.chatToolDefinitions(false,false).some(t=>app.isComputerTool(t.function.name)));
     await ctx.restoreForm();
     await ctx.formCommand({op:'clear'});
     await pub('window',{action:'raise',window:form});
     const shot=await pub('computer',{action:'screenshot'});
     assert(Math.max(shot.modelImage.width,shot.modelImage.height)<=1280,'Screenshot is larger than 1280 px');
     const editPoint=await img(fp('Test edit'));
     await pub('computer',{action:'click',...editPoint},true);
     await pub('computer',{action:'type',text:'Unified'});
     await expect(()=>state().edit==='Unified','Unified typing differs: '+state().edit);
     await pub('computer',{action:'key',keys:'ctrl+a'});
     await pub('computer',{action:'type',text:'Replaced'});
     await expect(()=>state().edit==='Replaced','Unified replacement differs: '+state().edit);
     await pub('read_ui',{window:form,query:'Test button'});
     const button=await img(fp('Test button'));
     await ctx.formCommand({op:'clear'});
     const click=await pub('computer',{action:'click',...button},true);
     await expect(()=>state().events.includes('button'),'Unified click failed: '+click.output);
     await pub('computer',{action:'wait',seconds:0.1});
     await pub('computer',{action:'move',...button});
     await pub('computer',{action:'scroll',...button,dy:1});
   });

   await test('Tools: recover from capture failures and invalid input',async()=>{
     failCapture=1;
     await ok('computer_screenshot',{reason:'transient failure'});
     captureFails=true;
     try{
       const r=await run('computer_screenshot',{reason:'failure'});
       assert(!r.ok&&/3 attempts/.test(r.output)&&/Next:/.test(r.output),r.output);
       const b=await run('computer_batch',{steps:[{tool:'computer_window',args:{action:'info',window:form}}]});
       assert(b.output.includes('already ran'),b.output);
     }finally{captureFails=false;}
     const bad=await run('computer_click',{x:99999,y:10});
     assert(!bad.ok&&bad.output.length>10,bad.output);
     await ok('computer_screenshot',{reason:'recovered'});
   });

   await test('Tools: restart input helper after it exits',async()=>{
     const helpers=spawned.filter(p=>(p.spawnargs||[]).some(a=>String(a).endsWith('win-input.ps1')));
     const last=helpers[helpers.length-1];
     last.kill();
     await sleep(500);
     const r=await run('computer_window',{action:'info',window:form});
     assert(r.ok&&r.output.includes(titles.form),r.output+' | helpers='+helpers.map(h=>h.pid+':'+(h.exitCode===null?'running':h.exitCode)).join(',')+' | status='+JSON.stringify(app.computerUseStatus()));
   });
 }catch(e){
   await test('Tools: integration setup',async()=>{throw e;});
 }finally{
   try{app?.stopComputerUse();}catch{}
   cp.spawn=original;
   process.chdir(previous);
   for(const p of spawned){
     try{if(p.exitCode===null&&(p.spawnargs||[]).some(a=>String(a).endsWith('win-input.ps1')))setTimeout(()=>{try{p.kill();}catch{}},300);}catch{}
   }
 }
};
