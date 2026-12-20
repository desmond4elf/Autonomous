/// <reference types="vite/client" />

interface ComputerUseResult {
  ok: boolean;
  error?: string;
  active?: boolean;
  image?: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
}

interface ComputerUseAPI {
  start: () => Promise<ComputerUseResult>;
  stop: () => Promise<ComputerUseResult>;
  togglePause?: () => Promise<{ paused: boolean }>;
  paused?: () => Promise<boolean>;
  onPaused?: (listener: (paused: boolean) => void) => () => void;
  status: () => Promise<ComputerUseResult>;
  screenshot: () => Promise<ComputerUseResult>;
  moveMouse: (x: number, y: number) => Promise<ComputerUseResult>;
  click: (x: number, y: number, button: 'left' | 'right') => Promise<ComputerUseResult>;
  typeText: (text: string) => Promise<ComputerUseResult>;
  onChanged: (listener: (active: boolean) => void) => () => void;
  /** Moves the floating overlay window by a pointer delta (DIP). */
  dragOverlay: (dx: number, dy: number) => void;
  /** Current action text for the floating overlay window. */
  onAction: (listener: (action: { kind: string; detail?: string }) => void) => () => void;
}

interface N8nConfig {
  baseUrl: string;
  hasKey: boolean;
  /** Key stored encrypted on disk (false: kept in memory only). */
  secure: boolean;
}

type N8nResult<T = unknown> = { ok: true; data: T; notes?: string[] } | { ok: false; error: string };

interface AgentBrowserState {
  open: boolean;
  visible: boolean;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

interface AgentBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

interface AgentBrowserAPI {
  status: () => Promise<AgentBrowserState>;
  toolbarAction: (action: string, url?: string) => Promise<AgentBrowserState>;
  onState: (listener: (state: AgentBrowserState) => void) => () => void;
  /** Positions the native page view over the docked panel's viewport placeholder. */
  setBounds: (bounds: AgentBrowserBounds) => Promise<AgentBrowserState>;
  /** browser_show asked to expand the docked browser panel. */
  onRequestOpen: (listener: () => void) => () => void;
}

interface TerminalEntry {
  id: number;
  stream: 'stdout' | 'stderr' | 'input' | 'system';
  text: string;
  time: number;
}

interface TerminalState {
  running: boolean;
  cwd: string;
  shell: string;
  exitCode: number | null;
  gitBranch: string | null;
  gitDirty: boolean;
  lastStatus: number | null;
  home: string;
}

interface TerminalSnapshot extends TerminalState {
  entries: TerminalEntry[];
  lastId: number;
}

interface TerminalAPI {
  status: () => Promise<TerminalSnapshot>;
  write: (command: string) => Promise<TerminalState>;
  interrupt: () => Promise<TerminalState>;
  clear: () => Promise<TerminalState>;
  restart: (cwd?: string) => Promise<TerminalSnapshot>;
  setCwd: (cwd: string) => Promise<TerminalState>;
  onOutput: (listener: (entry: TerminalEntry) => void) => () => void;
  onState: (listener: (state: TerminalState) => void) => () => void;
  onCleared: (listener: () => void) => () => void;
  onReset: (listener: (snapshot: TerminalSnapshot) => void) => () => void;
  /** terminal_show asked to expand the right panel on the Terminal tab. */
  onRequestOpen: (listener: () => void) => () => void;
}

interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; [key: string]: unknown };
}

interface McpServerView {
  id: string;
  name: string;
  type: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error: string;
  tools: McpToolInfo[];
  serverInfo: string;
}

interface McpAPI {
  list: () => Promise<McpServerView[]>;
  save: (config: unknown) => Promise<McpServerView[]>;
  delete: (id: string) => Promise<McpServerView[]>;
  toggle: (id: string, enabled: boolean) => Promise<McpServerView[]>;
  reconnect: (id: string) => Promise<McpServerView[]>;
  importJson: (text: string) => Promise<{ servers: McpServerView[]; imported: number }>;
  onState: (listener: (servers: McpServerView[]) => void) => () => void;
}

interface N8nAPI {
  getConfig: () => Promise<N8nConfig>;
  /** apiKey undefined keeps the stored key, '' removes it. */
  saveConfig: (baseUrl: string, apiKey?: string) => Promise<{ ok: boolean; error?: string; config?: N8nConfig; warning?: string }>;
  call: (op: string, args?: unknown) => Promise<N8nResult>;
}

interface UpdatesAPI {
  getState: () => Promise<import('../electron/shared').UpdateState>;
  check: () => Promise<import('../electron/shared').UpdateState>;
  /** Starts the installer or restarts into the downloaded update (only when phase is 'ready'). */
  install: () => Promise<{ ok: boolean; error?: string }>;
  /** Opens the new version's download (or the release page) in the browser. */
  openRelease: () => Promise<boolean>;
  setAutoCheck: (value: boolean) => Promise<boolean>;
  onState: (listener: (state: import('../electron/shared').UpdateState) => void) => () => void;
}

interface ModelListResult {
  ok: boolean;
  models?: string[];
  /** Context window reported by the provider for each model, when it reports one. */
  contexts?: Record<string, number>;
  error?: string;
}

interface ChatCompletionResult {
  ok: boolean;
  reply?: string;
  reasoning?: string;
  error?: string;
}

interface ElectronAPI {
  /** process.platform of the main process: 'win32' | 'darwin' | 'linux' | ... */
  platform?: string;
  minimizeWindow: () => Promise<void>;
  maximizeWindow: () => Promise<void>;
  closeWindow: () => Promise<void>;
  listModels: (baseUrl: string, apiKey: string, useApiKey?: boolean) => Promise<ModelListResult>;
  modelContext?: (baseUrl: string, apiKey: string, model: string, useApiKey?: boolean) => Promise<{ context: number | null }>;
  completeChat: (payload: {
    baseUrl: string;
    apiKey: string;
    useApiKey?: boolean;
    model: string;
    contextSize?: number;
    messages: { role: 'user' | 'assistant'; content: string }[];
  }) => Promise<ChatCompletionResult>;
  /** Opens the native folder picker. Resolves to the chosen path, or null if cancelled. */
  pickFolder: (defaultPath?: string) => Promise<string | null>;
  openFolder?: (folder: string) => Promise<{ ok: boolean; error?: string }>;
  /** App version from app.getVersion() (package.json version). */
  getVersion: () => Promise<string>;
  /** Saves the UI language for main-process dialogs and the next splash. */
  setLanguage?: (language: 'en' | 'fa') => Promise<string>;
  db: {
    loadChats: () => Promise<import('../electron/shared').PersistedChat[]>;
    saveChat: (chat: import('../electron/shared').PersistedChat) => Promise<{ ok: boolean; error?: string }>;
    deleteChat: (id: string) => Promise<{ ok: boolean; error?: string }>;
  };
  chat: {
    start: (request: import('../electron/shared').ChatRunRequest) => Promise<import('../electron/shared').StartResult>;
    abort: (requestId: string) => Promise<{ ok: boolean }>;
    steer?: (requestId: string, content: string) => Promise<{ ok: boolean }>;
    setPermission: (requestId: string, level: import('../electron/shared').PermissionLevel) => Promise<{ ok: boolean }>;
    approve: (
      requestId: string,
      callId: string,
      decision: import('../electron/shared').ApprovalDecision,
    ) => Promise<{ ok: boolean }>;
    onEvent: (listener: (event: import('../electron/shared').ChatRunEvent) => void) => () => void;
  };
  browser?: AgentBrowserAPI;
  mcp?: McpAPI;
  terminal?: TerminalAPI;
  computerUse: ComputerUseAPI;
  n8n: N8nAPI;
  settingsFile?: {
    load: () => Promise<string | null>;
    save: (value: string) => Promise<boolean>;
  };
  updates: UpdatesAPI;
}

interface Window {
  electronAPI?: ElectronAPI;
}
