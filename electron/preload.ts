import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  maximizeWindow: () => ipcRenderer.invoke('window:maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  thinkingOffRejected: (baseUrl: string, model: string) => ipcRenderer.invoke('models:thinkingOffRejected', baseUrl, model) as Promise<boolean>,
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
  computerUse: {
    start: () => ipcRenderer.invoke('computer-use:start'),
    stop: () => ipcRenderer.invoke('computer-use:stop'),
    setInputMode: (mode: string) => ipcRenderer.invoke('computer-use:input-mode', mode) as Promise<void>,
    overlayAction: () => ipcRenderer.invoke('overlay:action') as Promise<{ kind: string; detail?: string }>,
    dragOverlay: (dx: number, dy: number) => ipcRenderer.send('overlay:drag', dx, dy),
    setOverlayInteractive: (interactive: boolean) => ipcRenderer.send('overlay:interactive', interactive),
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
