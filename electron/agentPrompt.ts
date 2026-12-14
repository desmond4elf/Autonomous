// Pure (no Node imports): system prompt and tool schemas, shared with the renderer
// so the context analysis can count them.

export const WRITE_TOOLS = ['write_file', 'edit_file', 'run_command'] as const;

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and folders in a directory inside the working folder.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory path relative to the working folder. Defaults to ".".' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file inside the working folder. Lines are returned with line numbers.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the working folder.' },
          start_line: { type: 'integer', description: 'First line to read (1-based, optional).' },
          end_line: { type: 'integer', description: 'Last line to read (inclusive, optional).' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Search text in files inside the working folder (like grep). Skips node_modules, .git and build folders.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text (or regular expression when regex is true) to search for.' },
          path: { type: 'string', description: 'Folder to search in, relative to the working folder. Defaults to ".".' },
          regex: { type: 'boolean', description: 'Treat query as a regular expression.' },
          case_sensitive: { type: 'boolean', description: 'Match case. Default false.' },
          include: { type: 'string', description: 'Optional file name filter such as "*.ts" or "*.tsx,*.css".' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file inside the working folder. Needs user approval.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the working folder.' },
          content: { type: 'string', description: 'Full new file content.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Replace an exact string in a file inside the working folder. old_string must match exactly once unless replace_all is true. Needs user approval.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the working folder.' },
          old_string: { type: 'string', description: 'Exact text to replace (include enough context to be unique).' },
          new_string: { type: 'string', description: 'Replacement text.' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence.' },
        },
        required: ['path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description:
        'Run a shell command (PowerShell on Windows) with the working folder as the current directory. Output is captured and truncated. Needs user approval.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command to run.' },
          timeout_ms: { type: 'integer', description: 'Timeout in milliseconds (default 120000, max 600000).' },
        },
        required: ['command'],
      },
    },
  },
];


// ---------------------------------------------------------------------------
// Computer use (Windows desktop control). Exposed only while Computer use is on in Settings.
// Coordinates are pixels of the most recent computer_screenshot image.
// ---------------------------------------------------------------------------

export const COMPUTER_TOOL_NAMES = [
  'computer_screenshot',
  'computer_move',
  'computer_click',
  'computer_double_click',
  'computer_right_click',
  'computer_drag',
  'computer_scroll',
  'computer_type',
  'computer_key',
  'computer_open',
  'computer_wait',
] as const;

/** Computer tools that only look or wait; they never need approval. */
const COMPUTER_PASSIVE = ['computer_screenshot', 'computer_move', 'computer_wait'];

export function isComputerTool(name: string): boolean {
  return (COMPUTER_TOOL_NAMES as readonly string[]).includes(name);
}

/** Computer tools that act on the desktop (click, type, open, ...). */
export function isComputerMutating(name: string): boolean {
  return isComputerTool(name) && !COMPUTER_PASSIVE.includes(name);
}

const X_PROP = { type: 'integer', description: 'X in screenshot pixels (0 is the left edge).' };
const Y_PROP = { type: 'integer', description: 'Y in screenshot pixels (0 is the top edge).' };

export const COMPUTER_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'computer_screenshot',
      description:
        "Take a screenshot of the user's primary screen. Returns an image. All x/y coordinates in the other computer_* tools are pixels in this image. Call it before acting and after each action to verify the result.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_move',
      description: 'Move the mouse pointer to x,y (for example to hover).',
      parameters: { type: 'object', properties: { x: X_PROP, y: Y_PROP }, required: ['x', 'y'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_click',
      description: 'Click at x,y. Defaults to the left button.',
      parameters: {
        type: 'object',
        properties: {
          x: X_PROP,
          y: Y_PROP,
          button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button. Default left.' },
        },
        required: ['x', 'y'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_double_click',
      description: 'Double-click the left button at x,y (for example to open a file or select a word).',
      parameters: { type: 'object', properties: { x: X_PROP, y: Y_PROP }, required: ['x', 'y'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_right_click',
      description: 'Right-click at x,y to open a context menu.',
      parameters: { type: 'object', properties: { x: X_PROP, y: Y_PROP }, required: ['x', 'y'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_drag',
      description: 'Press the left button at (x1,y1), drag to (x2,y2) and release.',
      parameters: {
        type: 'object',
        properties: {
          x1: { ...X_PROP, description: 'Start X in screenshot pixels.' },
          y1: { ...Y_PROP, description: 'Start Y in screenshot pixels.' },
          x2: { ...X_PROP, description: 'End X in screenshot pixels.' },
          y2: { ...Y_PROP, description: 'End Y in screenshot pixels.' },
        },
        required: ['x1', 'y1', 'x2', 'y2'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_scroll',
      description: 'Scroll the mouse wheel at x,y. dy > 0 scrolls down, dy < 0 up; dx > 0 scrolls right. Units are wheel notches (about 3 lines each).',
      parameters: {
        type: 'object',
        properties: {
          x: X_PROP,
          y: Y_PROP,
          dy: { type: 'integer', description: 'Vertical notches (positive = down). Default 3.' },
          dx: { type: 'integer', description: 'Horizontal notches (positive = right). Default 0.' },
        },
        required: ['x', 'y'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_type',
      description:
        'Type text into the focused control with the keyboard. Supports any Unicode text, including Persian/Arabic. Click the target field first. Use "\\n" for Enter.',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: 'The text to type (up to 4000 characters).' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_key',
      description:
        'Press a key or key combination, for example "enter", "ctrl+l", "ctrl+shift+t", "alt+f4", "win", "f5", "ctrl+a". Separate several presses with spaces ("ctrl+a ctrl+c"). Names: enter, esc, tab, space, backspace, delete, home, end, pageup, pagedown, up, down, left, right, f1-f24, win, ctrl, alt, shift, or a single character.',
      parameters: {
        type: 'object',
        properties: { keys: { type: 'string', description: 'The key or combination(s) to press.' } },
        required: ['keys'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_open',
      description:
        'Open an application, file, folder or web address. target is an app name or path ("chrome", "notepad", "calc", "explorer", "C:\\Users\\me\\Documents") or an http/https URL, which opens in the default browser. Optionally pass url to open that address inside the named app, for example target "chrome" with url "https://example.com".',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'App name, file/folder path or http(s) URL.' },
          url: { type: 'string', description: 'Optional http(s) URL to open inside the target app.' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_wait',
      description: 'Wait for a page or app to load before the next action.',
      parameters: {
        type: 'object',
        properties: { seconds: { type: 'number', description: 'Seconds to wait (0.1 to 30). Default 1.' } },
      },
    },
  },
];

const COMPUTER_PROMPT = [
  "Computer use is ON: you can see and control the user's Windows desktop (primary screen) with the computer_* tools.",
  'If earlier replies in this conversation said you cannot control the mouse, keyboard or screen, they are outdated: computer control is available now. Do not repeat those claims; use the computer_* tools.',
  'Start with computer_screenshot. Coordinates are pixels in the most recent screenshot; never guess them. After each action take another screenshot to check it worked before continuing.',
  'To launch an app or website use computer_open (for example target "chrome" or an https URL) instead of hunting for icons. computer_type types real Unicode text (Persian works) into the focused field, so click the field first. Use computer_key for shortcuts and Enter.',
  'The Autonomous window itself may be visible on screen. Do not click the floating "Computer use" overlay. Mouse and keyboard actions need the user to approve once per turn unless the chat has Full access; if the user rejects, stop and ask what to do instead.',
  'Be careful with irreversible actions (sending messages, purchases, deleting, submitting forms): confirm with the user first. Never type passwords or secrets. If the model cannot see images, say so and use keyboard-only steps.',
].join('\n');

const COMPUTER_OFF_NOTE =
  'You cannot control the mouse, keyboard, screen or other apps unless the user turns on Computer use in Settings. If they ask for that, tell them to turn it on there (Settings > Computer use).';


// ---------------------------------------------------------------------------
// n8n workflow tools. Exposed only while an n8n URL and API key are configured.
// ---------------------------------------------------------------------------

export const N8N_TOOL_NAMES = [
  'list_workflows',
  'get_workflow',
  'update_workflow',
  'activate_workflow',
  'deactivate_workflow',
  'list_executions',
  'get_execution',
] as const;

export function isN8nTool(name: string): boolean {
  return (N8N_TOOL_NAMES as readonly string[]).includes(name);
}

/** n8n tools that change something on the server. */
export function isN8nWrite(name: string): boolean {
  return ['update_workflow', 'activate_workflow', 'deactivate_workflow'].includes(name);
}

const WORKFLOW_ID = { type: 'string', description: 'The n8n workflow id.' };

export const N8N_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_workflows',
      description: "List the user's n8n workflows (id, name, active state, tags, last update).",
      parameters: {
        type: 'object',
        properties: {
          search: { type: 'string', description: 'Optional text to filter workflow names.' },
          active: { type: 'boolean', description: 'Only active (true) or inactive (false) workflows.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_workflow',
      description: 'Get one n8n workflow with its nodes, connections and settings.',
      parameters: { type: 'object', properties: { id: WORKFLOW_ID }, required: ['id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_workflow',
      description:
        'Update an existing n8n workflow. Only the fields you pass (name, nodes, connections, settings) are replaced; the rest is kept. nodes and connections replace the whole value, so send the complete list. Needs user approval.',
      parameters: {
        type: 'object',
        properties: {
          id: WORKFLOW_ID,
          name: { type: 'string', description: 'New name.' },
          nodes: { type: 'array', items: { type: 'object' }, description: 'The complete new node list.' },
          connections: { type: 'object', description: 'The complete new connections object.' },
          settings: { type: 'object', description: 'New workflow settings.' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'activate_workflow',
      description: 'Activate an n8n workflow so its triggers run. Needs user approval.',
      parameters: { type: 'object', properties: { id: WORKFLOW_ID }, required: ['id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'deactivate_workflow',
      description: 'Deactivate an n8n workflow so its triggers stop running. Needs user approval.',
      parameters: { type: 'object', properties: { id: WORKFLOW_ID }, required: ['id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_executions',
      description: 'List recent n8n executions (id, workflow, status, start and stop time).',
      parameters: {
        type: 'object',
        properties: {
          workflow_id: { type: 'string', description: 'Only executions of this workflow.' },
          status: { type: 'string', enum: ['error', 'success', 'waiting', 'running', 'canceled'], description: 'Optional status filter.' },
          limit: { type: 'integer', description: 'How many to return (default 10, max 50).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_execution',
      description: 'Get one n8n execution. Set include_data to also get the node run data (can be large).',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The execution id.' },
          include_data: { type: 'boolean', description: 'Include run data (truncated). Default false.' },
        },
        required: ['id'],
      },
    },
  },
];

const N8N_PROMPT =
  'n8n is connected: you can list, read, update, activate and deactivate the user\'s n8n workflows and read their executions with list_workflows, get_workflow, update_workflow, activate_workflow, deactivate_workflow, list_executions and get_execution. Reads run immediately; changes need the user\'s approval. Before editing, call get_workflow and send back complete nodes/connections. Creating new workflows is not available; only existing workflows can be changed.';

function extraPrompt(options: { computer?: boolean; n8n?: boolean }): string {
  return [options.computer ? COMPUTER_PROMPT : COMPUTER_OFF_NOTE, options.n8n ? N8N_PROMPT : ''].filter(Boolean).join('\n');
}

export function buildSystemPrompt(workingDirectory: string | null, platform = 'win32', options: { computer?: boolean; n8n?: boolean } = {}): string {
  if (!workingDirectory) {
    return [
      'You are a helpful assistant inside the Autonomous desktop app. Answer clearly and concisely. Reply in the language the user writes in.',
      extraPrompt(options),
    ].join('\n');
  }
  const os =
    platform === 'win32'
      ? 'Windows (commands run in PowerShell)'
      : platform === 'darwin'
        ? "macOS (commands run in the user's login shell)"
        : platform + " (commands run in the user's login shell)";
  return [
    options.computer
      ? 'You are an autonomous assistant running inside the Autonomous desktop app, in work mode. You can work with files in the working folder AND you can see and control the desktop (mouse, keyboard, screen, apps) with the computer_* tools.'
      : 'You are an autonomous coding and file assistant running inside the Autonomous desktop app, in work mode.',
    `Working folder: ${workingDirectory}`,
    `Operating system: ${os}.`,
    options.computer
      ? 'File paths for the file tools are relative to the working folder, and those file tools cannot access files outside it. This limit does not apply to the computer_* tools, which control the whole desktop, any app and the screen.'
      : 'All file paths are relative to the working folder. You cannot access anything outside it.',
    options.computer
      ? 'File tools: list_dir, read_file and search_files run immediately. write_file, edit_file and run_command need the user to approve each call; if the user rejects a call, do not retry the same thing, ask or adjust instead. Desktop tools: computer_screenshot, computer_move, computer_click, computer_double_click, computer_right_click, computer_drag, computer_scroll, computer_type, computer_key, computer_open and computer_wait are available to you right now. When the user asks you to move the mouse, click, type, press keys, open an app or look at the screen, do it with these tools (start with computer_screenshot) instead of saying you cannot.'
      : 'Tools: list_dir, read_file and search_files run immediately. write_file, edit_file and run_command need the user to approve each call; if the user rejects a call, do not retry the same thing, ask or adjust instead.',
    'Work step by step: explore with list_dir/search_files/read_file before changing files, prefer small edit_file changes over rewriting whole files, and verify your work (for example by running the build or tests) when it makes sense.',
    'Keep messages short. When you are done, give a brief summary of what you changed. Reply in the language the user writes in.',
    extraPrompt(options),
  ].join('\n');
}
