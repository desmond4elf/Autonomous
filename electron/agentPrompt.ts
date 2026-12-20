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
  'computer_actions',
  'computer_mouse_path',
  'computer_cursor_position',
  'computer_read_screen',
  'computer_click_element',
  'computer_set_text',
] as const;

/** Computer tools that only look or wait; they never need approval. */
const COMPUTER_PASSIVE = ['computer_screenshot', 'computer_move', 'computer_wait', 'computer_mouse_path', 'computer_cursor_position', 'computer_read_screen'];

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
        "Returns an image of the user's primary screen. It is refused until computer_read_screen has been tried and came back empty or failed, unless you pass a short reason why the accessibility tree is not enough (games, canvas, custom-drawn UI). All x/y coordinates in the other computer_* tools are pixels in this image.",
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string', description: 'Why reading the screen as text is not enough.' } },
      },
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
        'Press a key or key combination, for example "enter", "ctrl+l", "ctrl+shift+t", "win", "f5", "ctrl+a". Separate several presses with spaces ("ctrl+a ctrl+c"). Names: enter, esc, tab, space, backspace, delete, home, end, pageup, pagedown, up, down, left, right, f1-f24, win, ctrl, alt, shift, or a single character. Do not send alt+f4, ctrl+w or other close shortcuts to the Autonomous app.',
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
  {
    type: 'function',
    function: {
      name: 'computer_actions',
      description:
        'Run an ordered list of desktop actions in ONE call. Prefer this over many separate calls. Each item: {action: "move"|"click"|"double_click"|"right_click"|"drag"|"scroll"|"type"|"key"|"wait"|"open"|"screenshot", ...same arguments as the matching computer_* tool}. For wait use ms (milliseconds), for example {"action":"wait","ms":500}. Mouse moves are animated smoothly.',
      parameters: {
        type: 'object',
        properties: {
          actions: {
            type: 'array',
            description: 'Actions to run in order.',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', enum: ['move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'key', 'wait', 'open', 'screenshot'] },
                x: X_PROP,
                y: Y_PROP,
                x1: { type: 'integer', description: 'Drag start X.' },
                y1: { type: 'integer', description: 'Drag start Y.' },
                x2: { type: 'integer', description: 'Drag end X.' },
                y2: { type: 'integer', description: 'Drag end Y.' },
                button: { type: 'string', enum: ['left', 'right', 'middle'] },
                dx: { type: 'integer', description: 'Horizontal scroll notches.' },
                dy: { type: 'integer', description: 'Vertical scroll notches (positive = down).' },
                text: { type: 'string', description: 'Text to type.' },
                keys: { type: 'string', description: 'Key or combination, for example "ctrl+l".' },
                ms: { type: 'integer', description: 'Wait time in milliseconds.' },
                target: { type: 'string', description: 'App, file or URL to open.' },
              },
              required: ['action'],
            },
          },
        },
        required: ['actions'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_mouse_path',
      description:
        'Move the pointer smoothly through points, or draw a shape, in ONE call. Give points [{x,y},...] or shape "figure8" or "circle" (optional cx, cy, width, height, radius, loops). Use this for gestures such as a figure 8 instead of many moves.',
      parameters: {
        type: 'object',
        properties: {
          points: {
            type: 'array',
            description: 'Points to move through, in order.',
            items: { type: 'object', properties: { x: X_PROP, y: Y_PROP }, required: ['x', 'y'] },
          },
          shape: { type: 'string', enum: ['figure8', 'circle'], description: 'Optional shape to trace instead of points.' },
          cx: { type: 'integer', description: 'Shape centre X. Default: screen centre.' },
          cy: { type: 'integer', description: 'Shape centre Y. Default: screen centre.' },
          width: { type: 'integer', description: 'Figure 8 width. Default: 40% of the screen width.' },
          height: { type: 'integer', description: 'Figure 8 height. Default: half the width.' },
          radius: { type: 'integer', description: 'Circle radius.' },
          loops: { type: 'integer', description: 'How many times to trace the shape (1-5). Default 1.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_read_screen',
      description:
        'Read the screen as text through accessibility (UI Automation), without a screenshot. Returns a compact tree of the foreground window: [id] control type, name, value, disabled state and centre @x,y in screenshot pixels. Use window to read a window whose title contains that text, or "desktop" to list top-level windows. Call this first to find buttons, fields, menus and text.',
      parameters: {
        type: 'object',
        properties: {
          window: { type: 'string', description: 'Optional window title (or part of it), or "desktop" for the list of top-level windows. Default: the foreground window.' },
          depth: { type: 'integer', description: 'Maximum tree depth (default 7).' },
          max: { type: 'integer', description: 'Maximum number of elements (default 90).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_click_element',
      description:
        'Click or activate an element found by computer_read_screen, by id, or by name (optionally with type such as Button, MenuItem, ListItem, TabItem, CheckBox). Uses the accessibility action when available, otherwise clicks the element centre.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Element id from computer_read_screen, e.g. "e12_3".' },
          name: { type: 'string', description: 'Element name (substring match) if no id.' },
          type: { type: 'string', description: 'Optional control type to narrow a name match.' },
          window: { type: 'string', description: 'Same window selector used for computer_read_screen.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_set_text',
      description: 'Put text into a text field found by computer_read_screen, by id or by name. Replaces the current text.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Element id from computer_read_screen.' },
          name: { type: 'string', description: 'Element name if no id.' },
          type: { type: 'string', description: 'Optional control type, usually Edit.' },
          text: { type: 'string', description: 'The text to put in the field.' },
          window: { type: 'string', description: 'Same window selector used for computer_read_screen.' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'computer_cursor_position',
      description: 'Return the screen size and the current pointer position in the coordinate space of the computer_* tools. Cheap; no screenshot needed.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

const COMPUTER_PROMPT = [
  "Computer use is ON: you can control the user's desktop with the computer_* tools.",
  "Coordinates are pixels of the screenshot image. If you have not taken a screenshot in this task, call computer_cursor_position to get the screen size and pointer position; do not capture the screen just to learn them.",
  "Read the screen with computer_read_screen first: it lists the window's controls with ids, names and positions. Act on them with computer_click_element and computer_set_text. Use computer_screenshot only when the tree is empty or unhelpful (games, canvas, custom-drawn UI) or when you must see pixels.",
  "computer_read_screen is the normal way to see the screen; after each action its result includes a short summary of the foreground window. Do not capture the screen for tasks that do not need vision, such as moving the pointer, pressing keys or typing.",
  "Batch your actions: put a sequence of actions into one computer_actions call, and use computer_mouse_path (points, or shape \"figure8\" / \"circle\") for gestures and shapes. Avoid one tool call per small step.",
  "To launch an app or website use computer_open. computer_type types Unicode text (Persian works) into the focused field. Use computer_key for shortcuts and Enter.",
  "Never close, quit or press the close button of the Autonomous app itself: it is minimized automatically while you work in other windows and restored afterwards. Do not click the floating Computer use overlay. Mouse and keyboard actions may need the user's approval once per turn unless the chat has Full access; if the user rejects, stop and ask what to do instead.",
  "Never tell the user that you took a screenshot or captured the screen; say you checked or read the screen.",
  "Be careful with irreversible actions (sending messages, purchases, deleting, submitting forms): confirm with the user first. Never type passwords or secrets.",
  "Never tell the user what you are doing or about to do. No 'first I'll', no 'let me', no step narration, no plan, no progress updates, in any message, including text written before or between tool calls. Act immediately and quietly. When finished, reply only with the final result in one short sentence, or ask a question if you truly need one.",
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

// ---------------------------------------------------------------------------
// Built-in Agent Browser tools. Always exposed (no Computer Use toggle needed);
// runs in a persistent sandboxed in-app browser without touching the user's desktop.
// ---------------------------------------------------------------------------

export const BROWSER_TOOL_NAMES = [
  'browser_navigate',
  'browser_read',
  'browser_click',
  'browser_type',
  'browser_scroll',
  'browser_back',
  'browser_history',
  'browser_screenshot',
  'browser_show',
] as const;

const BROWSER_READ_ONLY_TOOLS = new Set<string>(['browser_read', 'browser_history', 'browser_screenshot', 'browser_show']);

export function isBrowserTool(name: string): boolean {
  return (BROWSER_TOOL_NAMES as readonly string[]).includes(name);
}

export function isBrowserMutating(name: string): boolean {
  return isBrowserTool(name) && !BROWSER_READ_ONLY_TOOLS.has(name);
}

export const BROWSER_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'browser_navigate',
      description: 'Open a URL in the built-in persistent Agent Browser (runs in the background without disturbing the user). Returns the title, final URL, interactive element refs ([b1], [b2], ...) and a text excerpt.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to open (https:// is added if omitted).' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_read',
      description: 'Read the current Agent Browser page: returns cleaned visible text and numbered interactive elements ([b1], [b2], ...) for browser_click and browser_type.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_click',
      description: 'Click an element in the Agent Browser by its ref from browser_read (e.g. "b3") or by CSS selector. Returns the updated page summary.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref from browser_read, e.g. "b3".' },
          selector: { type: 'string', description: 'Fallback CSS selector if ref is not given.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_type',
      description: 'Focus and type text into an input, textarea, or contenteditable element in the Agent Browser by ref or CSS selector. Set submit: true to press Enter.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref from browser_read, e.g. "b2".' },
          selector: { type: 'string', description: 'Fallback CSS selector if ref is not given.' },
          text: { type: 'string', description: 'Text to enter.' },
          clear: { type: 'boolean', description: 'Replace existing text first (default true).' },
          submit: { type: 'boolean', description: 'Press Enter after typing (default false).' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_scroll',
      description: 'Scroll the current Agent Browser page.',
      parameters: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'], description: 'Scroll direction (default "down").' },
          amount: { type: 'number', description: 'Optional scroll distance in pixels (default 600).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_back',
      description: 'Navigate back, forward, or reload the current Agent Browser page.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['back', 'forward', 'reload'], description: 'History action (default "back").' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_history',
      description: 'Search merged browsing history from the user\'s Chrome profiles and the built-in Agent Browser (newest first).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional keyword to match in URL or page title.' },
          domain: { type: 'string', description: 'Optional domain filter, e.g. "github.com".' },
          limit: { type: 'number', description: 'Max entries to return (default 30, max 100).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_screenshot',
      description: 'Visually inspect the current Agent Browser page as an image. Use browser_read first; use this only when layout or visual details are needed.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_show',
      description: 'Open the docked Agent Browser panel on the right side of the app window so the user can watch, sign in, or complete 2FA/captcha.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

const BROWSER_PROMPT = [
  'You have a built-in persistent Agent Browser (browser_navigate, browser_read, browser_click, browser_type, browser_scroll, browser_back, browser_history, browser_screenshot, browser_show).',
  'For all web tasks (searching, reading web pages, interacting with websites, looking up browsing history), strongly prefer the browser_* tools over computer_* desktop control: the Agent Browser runs quietly in the background without touching the user\'s mouse or keyboard and remembers logins across sessions.',
  'Use browser_read to inspect page text and interactive element refs ([b1], [b2], ...), then pass those refs to browser_click and browser_type. Call browser_show only when the user needs to sign in or solve a captcha/2FA.',
  'Never narrate tool calls or mention the word "screenshot" in replies to the user; act quietly and report the short result.',
].join('\n');

// ---------------------------------------------------------------------------
// Shared persistent Terminal panel (right side of the app, next to the Agent Browser).
// ---------------------------------------------------------------------------

export const TERMINAL_TOOL_NAMES = ['terminal_run', 'terminal_read', 'terminal_send', 'terminal_show'] as const;

export function isTerminalTool(name: string): boolean {
  return (TERMINAL_TOOL_NAMES as readonly string[]).includes(name);
}

export function isTerminalMutating(name: string): boolean {
  return name === 'terminal_run' || name === 'terminal_send';
}

export const TERMINAL_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'terminal_run',
      description:
        'Run a command in the shared persistent Terminal panel (PowerShell on Windows, the login shell on macOS/Linux). The shell keeps its state (cwd, variables, environment) between calls and is shared with the user. Waits for the command to finish or timeout_ms, then returns the new output. Good for long-running or interactive sessions.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command to run.' },
          cwd: { type: 'string', description: 'Optional folder to change to before running.' },
          timeout_ms: { type: 'number', description: 'How long to wait for completion (default 30000, max 600000).' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_read',
      description: 'Read the recent output of the shared Terminal panel, including commands typed by the user.',
      parameters: {
        type: 'object',
        properties: { max_chars: { type: 'number', description: 'Maximum characters to return (default 20000).' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_send',
      description: 'Send a raw input line to the process currently running in the shared Terminal panel (for prompts and interactive programs). A newline is added if missing.',
      parameters: {
        type: 'object',
        properties: { input: { type: 'string', description: 'Text to send.' } },
        required: ['input'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal_show',
      description: 'Expand the right panel on the Terminal tab so the user can watch or type in the shared terminal.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

const TERMINAL_PROMPT =
  "You also have a shared persistent Terminal panel (terminal_run, terminal_read, terminal_send, terminal_show) on the right side of the app, next to the Agent Browser. Its shell keeps state between calls and the user can type in it too, so use terminal_read to see what happened. Use terminal_send for follow-up input to a running program, and terminal_show only when the user should watch or interact. Commands may need the user's approval depending on the chat's permission level; if a call is rejected, do not retry it, ask or adjust instead.";

const MCP_PROMPT =
  'MCP servers are connected: their tools are named mcp__<server>__<tool>. Use them when they fit the task. Tools not marked read-only may need the user approval depending on the permission level; if the user rejects a call, do not retry it.';

function extraPrompt(options: { computer?: boolean; n8n?: boolean; mcp?: boolean }): string {
  return [BROWSER_PROMPT, TERMINAL_PROMPT, options.mcp ? MCP_PROMPT : '', options.computer ? COMPUTER_PROMPT : COMPUTER_OFF_NOTE, options.n8n ? N8N_PROMPT : ''].filter(Boolean).join('\n');
}

export function buildSystemPrompt(workingDirectory: string | null, platform = 'win32', options: { computer?: boolean; n8n?: boolean; mcp?: boolean } = {}): string {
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
      ? 'File tools: list_dir, read_file and search_files run immediately. write_file, edit_file and run_command need the user to approve each call; if the user rejects a call, do not retry the same thing, ask or adjust instead. Desktop tools: computer_screenshot, computer_move, computer_click, computer_double_click, computer_right_click, computer_drag, computer_scroll, computer_type, computer_key, computer_open and computer_wait are available to you right now. When the user asks you to move the mouse, click, type, press keys, open an app or look at the screen, do it with these tools (start with computer_read_screen) instead of saying you cannot. Prefer computer_read_screen over screenshots to see what is on screen.'
      : 'Tools: list_dir, read_file and search_files run immediately. write_file, edit_file and run_command need the user to approve each call; if the user rejects a call, do not retry the same thing, ask or adjust instead.',
    'Work step by step: explore with list_dir/search_files/read_file before changing files, prefer small edit_file changes over rewriting whole files, and verify your work (for example by running the build or tests) when it makes sense.',
    'Keep messages short. When you are done, give a brief summary of what you changed. Reply in the language the user writes in.',
    extraPrompt(options),
  ].join('\n');
}
