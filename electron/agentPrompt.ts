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
        'Run a shell command silently on this computer (PowerShell on Windows, the login shell on macOS/Linux): in the working folder in Work mode, otherwise in the home folder. Output is captured and truncated, and the command is stopped on timeout or when the user stops the chat. GUI applications and background processes return after starting and remain running. Needs user approval unless the chat has Full access.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command to run.' },
          timeout_ms: { type: 'integer', description: 'Timeout in milliseconds (default 120000, max 600000).' },
          background: { type: 'boolean', description: 'Return shortly after starting a long-running process, leaving it running.' },
          wait: { type: 'boolean', description: 'Wait until the command exits, even when it launches an application or server.' },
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

/** The silent host command tool, also offered outside Work mode. */
export const RUN_COMMAND_TOOL_DEFINITION = TOOL_DEFINITIONS.find(
  (tool) => (tool as { function: { name: string } }).function.name === 'run_command',
) as (typeof TOOL_DEFINITIONS)[number];

export const PUBLIC_COMPUTER_TOOL_NAMES = ['computer', 'window', 'read_ui'] as const;

/** Public desktop tools plus internal and historical names, used for permissions and stored messages. */
export const COMPUTER_TOOL_NAMES = [
  ...PUBLIC_COMPUTER_TOOL_NAMES,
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
  'computer_batch',
  'computer_window',
  'computer_clipboard',
] as const;

/** Computer tools that only look or wait; they never need approval. */
const COMPUTER_PASSIVE = [
  'read_ui','computer_screenshot', 'computer_move', 'computer_wait', 'computer_mouse_path', 'computer_cursor_position', 'computer_read_screen'];

export function isComputerTool(name: string): boolean {
  return (COMPUTER_TOOL_NAMES as readonly string[]).includes(name);
}

/** Computer tools that act on the desktop (click, type, open, ...). */
export function isComputerMutating(name: string): boolean {
  return isComputerTool(name) && !COMPUTER_PASSIVE.includes(name);
}

const pointSchema = { type: 'integer' };
const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: 'function' as const, function: { name, description, parameters: { type: 'object', properties, required } } });

const computerProperties: Record<string, unknown> = {
      action: { type: 'string', enum: ['screenshot', 'zoom', 'click', 'double_click', 'right_click', 'move', 'drag', 'type', 'key', 'scroll', 'wait', 'batch'] },
      x: pointSchema,
      y: pointSchema,
      path: { type: 'array', items: { type: 'array', items: pointSchema }, description: 'Drag points [[x,y],...], start to end.' },
      text: { type: 'string' },
      replace: { type: 'boolean', description: 'For type: select all existing text in the field before typing.' },
      keys: { type: 'string', description: 'e.g. enter, esc, ctrl+a. Separate successive presses with spaces.' },
      dy: { type: 'integer', description: 'Scroll notches; positive down, default 3.' },
      dx: { type: 'integer', description: 'Scroll notches; positive right.' },
      seconds: { type: 'number', description: '0.1-30.' },
      display: { type: 'integer', description: 'Screenshot monitor, starting at 1.' },
      region: { type: 'array', items: pointSchema, description: 'Zoom region [x1, y1, x2, y2] in the main screenshot.' },
      use_zoom: { type: 'boolean', description: 'True only when these coordinates are pixels of the latest zoom image.' },
      actions: {
        type: 'array',
        description: 'For batch: ordered actions, each with the same fields as this tool (click, double_click, right_click, move, drag, type, key, scroll, wait).',
        items: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['click', 'double_click', 'right_click', 'move', 'drag', 'type', 'key', 'scroll', 'wait'] },
            x: pointSchema, y: pointSchema,
            path: { type: 'array', items: { type: 'array', items: pointSchema } },
            text: { type: 'string' }, replace: { type: 'boolean' },
            keys: { type: 'string' }, dy: { type: 'integer' }, dx: { type: 'integer' },
            seconds: { type: 'number' }, use_zoom: { type: 'boolean' },
          },
          required: ['action'],
        },
      },
};

export const COMPUTER_TOOL_DEFINITIONS = [
  fn('computer',
    'Control the desktop. Coordinates are pixels of the latest main screenshot; the app converts them. Every call returns a fresh screenshot. ' +
    'batch: actions, executed in order, with one screenshot at the end. click, double_click, right_click, move: x,y. drag: path. type: text at current focus, or x,y to click first; replace=true selects existing text first. key: keys. scroll: x,y and dy/dx. wait: seconds. screenshot: optional display. zoom: region [x1,y1,x2,y2] in the main screenshot. Coordinates refer to the main screenshot unless use_zoom is true.',
    computerProperties, ['action']),
  fn('window', 'Optional window helper. list shows windows and displays; open launches an app, file or URL given as target.',
    {
      action: { type: 'string', enum: ['list', 'raise', 'minimize', 'restore', 'maximize', 'open'] },
      window: { type: 'string', description: 'Window title, app name or id.' },
      target: { type: 'string', description: 'One app name, file path or URL. For a file, pass only its path to open it in its default app.' },
    }, ['action']),
  fn('read_ui', 'Optional: list accessible control names and their screenshot coordinates when the screenshot is unclear.',
    {
      window: { type: 'string' },
      query: { type: 'string', description: 'Filter by name or control type.' },
    }),
];

const COMPUTER_PROMPT = [
  'Core rule: with Computer use on, every user instruction is a task for you to perform on the computer now, yourself, using your tools. Never give the user instructions to do it themselves, never hand steps back, and never ask for information you can see or obtain yourself. Ask only for passwords or secrets, confirmation of irreversible actions, or when the goal is genuinely ambiguous.',
  'Computer use is ON. The Computer use switch is in the sidebar footer of the Autonomous window, not in Settings (Settings has only Model and General tabs).',
  'Use the computer tool to see and control the desktop: observe the latest screenshot, act, then check the screenshot returned by that action. Each action returns a fresh screenshot, so do not request another screenshot just to verify it.',
  'Always use pixel coordinates from the latest main screenshot, with x and y starting at 0 in the top-left corner and the width and height stated with that screenshot. Your coordinates are used exactly; do not use normalized coordinates or convert them.',
  'Use computer action batch for predictable sequences, such as filling several form fields or entering spreadsheet cells, and check the single screenshot returned at the end. Split the sequence only before a step whose target or content depends on an unseen result. A tool result only reports that input was sent; verify the intended effect in the returned screenshot.',
  'If a field already has focus, type directly into it. Otherwise click it and type, or send type with x,y. Use replace=true to replace existing field text. Use Tab and Shift+Tab to move between form fields. Keyboard shortcuts: Ctrl+S saves, Ctrl+Shift+S opens Save As, Ctrl+A selects all, Ctrl+C and Ctrl+V copy and paste, Ctrl+End moves to the end of a document, Alt+F opens File. Use Command instead of Ctrl on macOS.',
  'File dialogs such as Save As normally focus the File name box with its text selected: type the full destination path directly, then press Enter or click Save, and stop the batch there so you can see any overwrite confirmation. Only confirm overwriting when the user authorized it. If a result lists dialog controls, use those coordinates.',
  'For boards and other grid UIs, prefer clicking an item to select it, checking the returned screenshot to verify the selection, and then clicking the destination in a separate step. Use dragging only if needed. For small targets, use zoom; its result explains how to convert zoom coordinates.',
  'Use zoom only when a target or text is too small to read; click clearly visible controls directly. Use read_ui with a specific query to get exact coordinates of standard app controls if a click misses or you are unsure. In spreadsheets, use Ctrl+G, type the cell address and press Enter to select a cell, then type values and use Tab, Enter or arrow keys, all in one batch. Copying a selected web table and pasting it into a spreadsheet can transfer all cells at once.',
  'If an action reports no visible change, check the returned screenshot before repeating it; the input may still have been delivered. Clicking an already focused field may not change the screen.',
  'Never script mouse or keyboard input through run_command. Send input only through the computer tool. To open a file in a specific application, use the window tool with action open and a target such as notepad C:\\folder\\file.txt on Windows, or start the application directly; GUI launches return after the application starts.',
  'Pixel-only, canvas, game, and remote apps are normal. If read_ui or the UI tree has no controls, act directly using the screenshot coordinates; zoom for small targets. Never hand visible work back to the user.',
  'If an action has no effect, use the returned screenshot to correct it or try another method. For games, read the visible labels to determine which side belongs to the user and act only for that side.',
  'Keep the Autonomous window open; do not close it or use its overlay. If the user rejects an action, stop and ask. Confirm with the user before irreversible actions such as sending messages, purchases or deletion. Never type passwords or secrets.',
  'Before finishing, verify every requested value and the final result, using zoom or read_ui if text is unclear. Never claim success without verification. If you cannot verify something after a reasonable correction, stop and tell the user clearly what is unverified or incomplete and what remains.',
].join('\n');

const COMPUTER_OFF_NOTE =
  'You cannot control the mouse, keyboard, screen or other apps unless the user turns on Computer use. If they ask for that, tell them to turn on the Computer use switch in the sidebar footer of the Autonomous window. It is not in Settings: Settings has only the Model and General tabs. Never invent a settings location; if you are not sure where a control is, say so.';


const COMMAND_PROMPT =
  'Use run_command for command-line work (PowerShell on Windows, the login shell on macOS/Linux). If a call is rejected, do not retry it. For websites, use the user\'s browser through the computer tool; there is no built-in browser.';

const COMMAND_PROMPT_OFF =
  'Use run_command for shell commands on this computer (PowerShell on Windows, the login shell on macOS/Linux); if a call is rejected, do not retry it. There is no built-in browser.';

const MCP_PROMPT =
  'MCP servers are connected: their tools are named mcp__<server>__<tool>. Use them when they fit the task. Tools not marked read-only may need the user approval depending on the permission level; if the user rejects a call, do not retry it.';

function ownWindowPrompt(platform: string): string {
  return 'Use the visible labels on controls. Check the layout; do not assume a default orientation for a board or grid; check which side or role belongs to the user. ' +
    'Do not use the Autonomous app itself for the task. If its window covers the target, minimize it using ' +
    (platform === 'darwin' ? 'its yellow button at the top left.' : 'its Minimize button at the top right.');
}

function extraPrompt(options: { computer?: boolean; mcp?: boolean }, platform: string): string {
  return [
    options.computer ? COMMAND_PROMPT : COMMAND_PROMPT_OFF,
    options.mcp ? MCP_PROMPT : '',
    options.computer ? COMPUTER_PROMPT + '\n' + ownWindowPrompt(platform) : COMPUTER_OFF_NOTE,
  ].filter(Boolean).join('\n');
}

/** Tools sent to the model for the current chat mode. Desktop tools are included only when Computer use is on. */
export function chatToolDefinitions<M>(workMode: boolean, computer: boolean, mcp: readonly M[] = []) {
  const tools = [
    ...mcp,
    ...(workMode ? TOOL_DEFINITIONS : [RUN_COMMAND_TOOL_DEFINITION]),
    ...(computer ? COMPUTER_TOOL_DEFINITIONS : []),
  ];
  return tools;
}

export function buildSystemPrompt(workingDirectory: string | null, platform = 'win32', options: { computer?: boolean; mcp?: boolean } = {}): string {
  if (!workingDirectory && !options.computer) {
    return [
      'You are Autonomous, a helpful assistant in the Autonomous desktop app. Answer clearly and concisely in the language the user writes in.',
      'Use run_command for shell commands when needed; do not retry a rejected call. There is no built-in browser.',
      'If the user asks you to control the desktop, mouse, keyboard or other apps, tell them to turn on Computer use with the switch in the sidebar footer (not in Settings, which has only Model and General tabs). Never invent settings locations.',
      options.mcp ? 'Use the connected MCP tools (mcp__<server>__<tool>) when relevant; do not retry a rejected call.' : '',
    ].filter(Boolean).join('\n');
  }
  if (!workingDirectory) {
    return [
      'You are a helpful assistant inside the Autonomous desktop app. Answer clearly and concisely. Reply in the language the user writes in.',
      extraPrompt(options, platform),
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
      ? 'You are an autonomous assistant running inside the Autonomous desktop app, in work mode. You can work with files in the working folder AND you can see and control the desktop (mouse, keyboard, screen, apps) with the computer tool.'
      : 'You are an autonomous coding and file assistant running inside the Autonomous desktop app, in work mode.',
    `Working folder: ${workingDirectory}`,
    `Operating system: ${os}.`,
    options.computer
      ? 'File paths for the file tools are relative to the working folder, and those file tools cannot access files outside it. This limit does not apply to the computer tool, which control the whole desktop, any app and the screen.'
      : 'All file paths are relative to the working folder. You cannot access anything outside it.',
    options.computer
      ? 'File tools: list_dir, read_file and search_files run immediately. write_file, edit_file and run_command need the user to approve each call; if the user rejects a call, do not retry the same thing, ask or adjust instead. The computer, window and read_ui tools are available to you right now. Use them when the user asks for a desktop action or to open an app.'
      : 'Tools: list_dir, read_file and search_files run immediately. write_file, edit_file and run_command need the user to approve each call; if the user rejects a call, do not retry the same thing, ask or adjust instead.',
    'Work step by step: explore with list_dir/search_files/read_file before changing files, prefer small edit_file changes over rewriting whole files, and verify your work (for example by running the build or tests) when it makes sense.',
    'Keep messages short. When you are done, give a brief summary of what you changed. Reply in the language the user writes in.',
    extraPrompt(options, platform),
  ].join('\n');
}
