export const agents = {
  codex: {
    label: 'Codex',
    install: 'npm install -g @openai/codex',
    docs: 'https://developers.openai.com/codex/cli/',
  },
  claude: {
    label: 'Claude Code',
    install: 'npm install -g @anthropic-ai/claude-code@latest',
    docs: 'https://code.claude.com/docs/en/setup',
  },
  pi: {
    label: 'Pi',
    install: 'npm install -g --ignore-scripts @earendil-works/pi-coding-agent',
    docs: 'https://docs.earendil.com/pi/latest/quickstart',
  },
  opencode: {
    label: 'OpenCode',
    install: 'npm install -g @opencode/cli',
    docs: 'https://opencode.ai/docs/',
  },
} as const
export type Agent = keyof typeof agents
export const agentNames = Object.keys(agents) as Agent[]
export const actions = [
  'read',
  'click',
  'navigate',
  'open_tab',
  'selection',
  'style.inspect',
  'style.preview',
  'style.save',
  'style.discard',
  'tabs',
  'focus',
  'screenshot',
  'console',
  'network',
  'evaluate',
  'web_tools',
  'web_call',
] as const
export type Request = {
  action: (typeof actions)[number]
  target?: string
  offset?: number
  input?: string
  name?: string
}
export type Response = { text?: string; image?: string; error?: string }
export type Client =
  | { type: 'start'; agent: Agent; cwd: string }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'stop' }
  | { type: 'usercss'; id: string; css: string }
  | { type: 'result'; id: string; result: Response }
export type Server =
  | {
      type: 'startError'
      reason: 'agentRunning' | 'agentMissing' | 'absolutePath' | 'directoryRequired'
    }
  | { type: 'agents'; agents: Agent[]; styles?: boolean }
  | { type: 'usercss'; id: string; url?: string; error?: string }
  | { type: 'started'; agent: Agent; cwd: string }
  | { type: 'data'; data: string }
  | { type: 'exit'; code: number }
  | { type: 'error'; error: string }
  | { type: 'tool'; id: string; request: Request }
