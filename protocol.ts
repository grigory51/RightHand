import type { SavedStyle, StyleChanges, StyleScope } from './style.js'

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
  'style.list',
  'style.get',
  'style.create',
  'style.update',
  'style.delete',
  'style.merge',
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
export type StyleWrite = { contextId: string } & (
  | { action: 'style.create'; name: string; css: string; enabled?: boolean; scope?: StyleScope }
  | { action: 'style.update'; styleId: string; name?: string; css?: string; enabled?: boolean; scope?: StyleScope }
  | { action: 'style.delete'; styleId: string }
  | { action: 'style.merge'; styleIds: string[]; name: string; enabled?: boolean; scope?: StyleScope }
)
type StyleRequest = StyleWrite
  | { action: 'style.preview'; target: string; name: string; input: string; scope?: StyleScope }
  | { action: 'style.save'; target: string; scope?: StyleScope }
export type Request = StyleRequest | {
  action: Exclude<(typeof actions)[number], StyleRequest['action']>
  target?: string
  offset?: number
  input?: string
}
export type Response = { text?: string; image?: string; error?: string }
// Hosts before saved-style editing advertised preview support with true.
export type StyleSupport = boolean | 'crud'
export type StyleBackup = { type: 'styleBackup'; id: string; styles: SavedStyle[]; changed: StyleChanges; restore: boolean }
export type StyleBackupReply = { type: 'styleBackup'; id: string } & (
  | { status: 'style'; style: SavedStyle }
  | { status: 'done' | 'error' }
)
export type Launch =
  | { type: 'start'; agent: Agent; cwd: string }
  | { type: 'resume'; agent: Agent; cwd: string; id?: string }
export type SessionSummary = { id: string; title: string; cwd: string; updated: number }
export type SessionList = { type: 'sessions'; requestId: string; agent: Agent } & (
  | { sessions: SessionSummary[] }
  | { error: 'sessionListFailed' }
)
export type Client =
  | Launch
  | { type: 'listSessions'; requestId: string; agent: Agent }
  | { type: 'cancelSessionList'; requestId: string }
  | StyleBackup
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'stop' }
  | { type: 'usercss'; id: string; css: string }
  | { type: 'result'; id: string; result: Response }
export type Server =
  | {
      type: 'startError'
      reason:
        | 'agentRunning' | 'agentMissing' | 'absolutePath' | 'directoryRequired'
        | 'invalidSessionId' | 'openCodeTarget' | 'openCodeNoSession' | 'openCodeListFailed'
    }
  | { type: 'agents'; agents: Agent[]; styles?: StyleSupport; resume?: boolean; sessionList?: boolean; styleBackup?: boolean }
  | SessionList
  | StyleBackupReply
  | { type: 'usercss'; id: string; url?: string; error?: string }
  | { type: 'started'; agent: Agent; cwd: string; resumed?: boolean }
  | { type: 'data'; data: string }
  | { type: 'exit'; code: number }
  | { type: 'error'; error: string }
  | { type: 'tool'; id: string; request: Request }
