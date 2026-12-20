import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  maximizeWindow: () => ipcRenderer.invoke('window:maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  listModels: (baseUrl: string, apiKey: string, useApiKey?: boolean) => ipcRenderer.invoke('models:list', baseUrl, apiKey, useApiKey),
  modelContext: (baseUrl: string, apiKey: string, model: string, useApiKey?: boolean) => ipcRenderer.invoke('models:context', baseUrl, apiKey, model, useApiKey),
  completeChat: (payload: {
    baseUrl: string;
    apiKey: string;
    useApiKey?: boolean;
    model: string;
    contextSize?: number;
    messages: { role: 'user' | 'assistant'; content: string }[];
  }) => ipcRenderer.invoke('chat:complete', payload),
  pickFolder: (defaultPath?: string) => ipcRenderer.invoke('dialog:pick-folder', defaultPath) as Promise<string | null>,
  openFolder: (folder: string) => ipcRenderer.invoke('shell:open-folder', folder) as Promise<{ ok: boolean; error?: string }> ,
  getVersion: () => ipcRenderer.invoke('app:version') as Promise<string>,
  setLanguage: (language: string) => ipcRenderer.invoke('app:set-language', language) as Promise<string>,
  settingsFile: {
    load: () => ipcRenderer.invoke('settings:load') as Promise<string | null>,
    save: (value: string) => ipcRenderer.invoke('settings:save', value) as Promise<boolean>,
  },
  updates: {
    getState: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    openRelease: () => ipcRenderer.invoke('update:open'),
    setAutoCheck: (value: boolean) => ipcRenderer.invoke('update:set-auto', value),
    onState: (listener: (state: unknown) => void) => {
      const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
      ipcRenderer.on('update:state', wrapped);
      return () => ipcRenderer.removeListener('update:state', wrapped);
    },
  },
  db: {
    loadChats: () => ipcRenderer.invoke('db:load'),
    saveChat: (chat: unknown) => ipcRenderer.invoke('db:save-chat', chat),
    deleteChat: (id: string) => ipcRenderer.invoke('db:delete-chat', id),
  },
  chat: {
    start: (request: unknown) => ipcRenderer.invoke('chat:start', request),
    abort: (requestId: string) => ipcRenderer.invoke('chat:abort', requestId),
    steer: (requestId: string, content: string) => ipcRenderer.invoke('chat:steer', requestId, content),
    setPermission: (requestId: string, level: string) => ipcRenderer.invoke('chat:permission', requestId, level),
    approve: (requestId: string, callId: string, decision: string) =>
      ipcRenderer.invoke('chat:approve', requestId, callId, decision),
    onEvent: (listener: (event: unknown) => void) => {
      const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
      ipcRenderer.on('chat:event', wrapped);
      return () => ipcRenderer.removeListener('chat:event', wrapped);
    },
  },
  browser: {
    status: () => ipcRenderer.invoke('browser:status'),
    toolbarAction: (action: string, url?: string) => ipcRenderer.invoke('browser:toolbar', action, url),
    onState: (listener: (state: unknown) => void) => {
      const wrapped = (_event: IpcRendererEvent, state: unknown) => listener(state);
      ipcRenderer.on('browser:state', wrapped);
      return () => ipcRenderer.removeListener('browser:state', wrapped);
    },
    setBounds: (bounds: { x: number; y: number; width: number; height: number; visible: boolean }) =>
      ipcRenderer.invoke('browser:setBounds', bounds),
    onRequestOpen: (listener: () => void) => {
      const wrapped = () => listener();
      ipcRenderer.on('browser:requestOpen', wrapped);
      return () => ipcRenderer.removeListener('browser:requestOpen', wrapped);
    },
  },
  terminal: {
    status: () => ipcRenderer.invoke('terminal:status'),
    write: (command: string) => ipcRenderer.invoke('terminal:write', command),
    interrupt: () => ipcRenderer.invoke('terminal:interrupt'),
    clear: () => ipcRenderer.invoke('terminal:clear'),
    restart: (cwd?: string) => ipcRenderer.invoke('terminal:restart', cwd),
    setCwd: (cwd: string) => ipcRenderer.invoke('terminal:setCwd', cwd),
    onOutput: (listener: (entry: any) => void) => {
      const wrapped = (_event: IpcRendererEvent, entry: unknown) => listener(entry);
      ipcRenderer.on('terminal:output', wrapped);
      return () => ipcRenderer.removeListener('terminal:output', wrapped);
    },
    onState: (listener: (state: any) => void) => {
      const wrapped = (_event: IpcRendererEvent, state: unknown) => listener(state);
      ipcRenderer.on('terminal:state', wrapped);
      return () => ipcRenderer.removeListener('terminal:state', wrapped);
    },
    onCleared: (listener: () => void) => {
      const wrapped = () => listener();
      ipcRenderer.on('terminal:cleared', wrapped);
      return () => ipcRenderer.removeListener('terminal:cleared', wrapped);
    },
    onReset: (listener: (snapshot: any) => void) => {
      const wrapped = (_event: IpcRendererEvent, snapshot: unknown) => listener(snapshot);
      ipcRenderer.on('terminal:reset', wrapped);
      return () => ipcRenderer.removeListener('terminal:reset', wrapped);
    },
    onRequestOpen: (listener: () => void) => {
      const wrapped = () => listener();
      ipcRenderer.on('terminal:requestOpen', wrapped);
      return () => ipcRenderer.removeListener('terminal:requestOpen', wrapped);
    },
  },
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list'),
    save: (config: unknown) => ipcRenderer.invoke('mcp:save', config),
    delete: (id: string) => ipcRenderer.invoke('mcp:delete', id),
    toggle: (id: string, enabled: boolean) => ipcRenderer.invoke('mcp:toggle', id, enabled),
    reconnect: (id: string) => ipcRenderer.invoke('mcp:reconnect', id),
    importJson: (text: string) => ipcRenderer.invoke('mcp:importJson', text),
    onState: (listener: (servers: unknown) => void) => {
      const wrapped = (_event: IpcRendererEvent, servers: unknown) => listener(servers);
      ipcRenderer.on('mcp:state', wrapped);
      return () => ipcRenderer.removeListener('mcp:state', wrapped);
    },
  },
  n8n: {
    getConfig: () => ipcRenderer.invoke('n8n:config'),
    saveConfig: (baseUrl: string, apiKey?: string) => ipcRenderer.invoke('n8n:save', baseUrl, apiKey),
    call: (op: string, args?: unknown) => ipcRenderer.invoke('n8n:call', op, args),
  },
  computerUse: {
    start: () => ipcRenderer.invoke('computer-use:start'),
    stop: () => ipcRenderer.invoke('computer-use:stop'),
    togglePause: () => ipcRenderer.invoke('computer-use:pause') as Promise<{ paused: boolean }>,
    paused: () => ipcRenderer.invoke('computer-use:paused') as Promise<boolean>,
    onPaused: (listener: (paused: boolean) => void) => {
      const wrapped = (_event: IpcRendererEvent, paused: boolean) => listener(Boolean(paused));
      ipcRenderer.on('computer-use:paused', wrapped);
      return () => ipcRenderer.removeListener('computer-use:paused', wrapped);
    },
    dragOverlay: (dx: number, dy: number) => ipcRenderer.send('overlay:drag', dx, dy),
    status: () => ipcRenderer.invoke('computer-use:status'),
    screenshot: () => ipcRenderer.invoke('computer-use:screenshot'),
    moveMouse: (x: number, y: number) => ipcRenderer.invoke('computer-use:move', x, y),
    click: (x: number, y: number, button: 'left' | 'right') => ipcRenderer.invoke('computer-use:click', x, y, button),
    typeText: (text: string) => ipcRenderer.invoke('computer-use:type', text),
    onAction: (listener: (action: { kind: string; detail?: string }) => void) => {
      const wrapped = (_event: IpcRendererEvent, action: { kind: string; detail?: string }) => listener(action);
      ipcRenderer.on('computer-use:action', wrapped);
      return () => ipcRenderer.removeListener('computer-use:action', wrapped);
    },
    onChanged: (listener: (active: boolean) => void) => {
      const wrapped = (_event: IpcRendererEvent, active: boolean) => listener(Boolean(active));
      ipcRenderer.on('computer-use:changed', wrapped);
      return () => ipcRenderer.removeListener('computer-use:changed', wrapped);
    },
  },
});
