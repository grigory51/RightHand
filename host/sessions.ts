import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { z } from 'zod'
import type { Agent, SessionSummary } from '../protocol.js'
import { codexSessions } from './codex.js'
import { openCodeSessionId, openCodeSessions } from './opencode.js'

export const workspaces = join(homedir(), '.local/righthand/workspace')
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function validSessionId(agent: Agent, id: string) {
  return typeof id === 'string' && (agent === 'opencode' ? openCodeSessionId : uuid).test(id)
}

async function directory(path: string) {
  try {
    if (!(await lstat(path)).isDirectory()) return []
    return await readdir(path, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

const event = z.object({
  type: z.string(),
  id: z.string().optional(),
  sessionId: z.string().optional(),
  cwd: z.string().optional(),
  name: z.string().optional(),
  customTitle: z.string().optional(),
  aiTitle: z.string().optional(),
  summary: z.string().optional(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  message: z.object({ role: z.string(), content: z.unknown() }).optional(),
})

function firstText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    const part = content.find((item) => item?.type === 'text' && typeof item.text === 'string')
    if (part) return part.text.trim()
  }
  return ''
}

type Log = { file: string; updated: number }

// Both CLIs put the initial prompt near the beginning and can append a title much later.
// Bound reads even when transcripts contain large images or tool output.
async function describe(log: Log, agent: 'claude' | 'pi', folders: Set<string>): Promise<SessionSummary | undefined> {
  const file = await open(log.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || !info.size) return
    const chunk = 64 * 1024
    const read = async (position: number, length: number) => {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position)
      return buffer.toString('utf8', 0, bytesRead).split('\n')
    }
    const lines = await read(0, info.size <= 3 * chunk ? info.size : 2 * chunk)
    if (info.size > 3 * chunk) {
      lines.pop()
      lines.push(...(await read(info.size - chunk, chunk)).slice(1))
    }
    let id = agent === 'claude' ? basename(log.file, '.jsonl') : ''
    let cwd = ''
    let title = ''
    let summary = ''
    let prompt = ''
    for (const line of lines) {
      if (!line) continue
      let record: unknown
      try {
        record = JSON.parse(line)
      } catch {
        // A running CLI may still be appending its last record.
        continue
      }
      const entry = event.safeParse(record).data
      if (!entry || entry.isSidechain) continue
      if (agent === 'pi') {
        if (entry.type === 'session') {
          id = entry.id ?? ''
          cwd = entry.cwd ?? ''
          if (!folders.has(cwd)) return
        }
        if (entry.type === 'session_info') title = entry.name?.trim() ?? ''
      } else {
        if (entry.sessionId && entry.sessionId !== id) continue
        if (!cwd && entry.cwd) {
          cwd = entry.cwd
          if (!folders.has(cwd)) return
        }
        if (entry.customTitle) title = entry.customTitle.trim()
        if (entry.aiTitle || entry.summary) summary = (entry.aiTitle || entry.summary || '').trim()
      }
      if (!prompt && !entry.isMeta && entry.message?.role === 'user') {
        const text = firstText(entry.message.content)
        if (!/^<(?:local-command|command-name|system-reminder|task-notification)/.test(text)) prompt = text
      }
    }
    if (!cwd || !validSessionId(agent, id)) return
    return { id, cwd, updated: log.updated, title: title || summary || prompt }
  } finally {
    await file.close()
  }
}

async function fileSessions(agent: 'claude' | 'pi', folders: Set<string>, signal: AbortSignal) {
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const pi = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi/agent')
  const directories = new Set<string>()
  for (const cwd of folders) {
    if (agent === 'claude') directories.add(join(claude, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')))
    else directories.add(process.env.PI_CODING_AGENT_SESSION_DIR ||
      join(pi, 'sessions', '--' + cwd.slice(1).replace(/[/\\:]/g, '-') + '--'))
  }
  const logs: Log[] = []
  for (const path of directories) {
    signal.throwIfAborted()
    for (const entry of await directory(path)) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const file = join(path, entry.name)
      const info = await lstat(file).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (info?.isFile()) logs.push({ file, updated: info.mtimeMs })
    }
  }
  logs.sort((a, b) => b.updated - a.updated)
  const entries = new Map<string, SessionSummary>()
  for (const log of logs) {
    signal.throwIfAborted()
    const result = await describe(log, agent, folders).catch((error) => {
      if (error.code !== 'ENOENT' && error.code !== 'ELOOP') throw error
    })
    if (result && !entries.has(result.id)) entries.set(result.id, result)
    if (entries.size === 100) break
  }
  return [...entries.values()]
}

export async function listSessions(agent: Agent, file: string, signal: AbortSignal) {
  const folders = new Set<string>()
  for (const entry of await directory(workspaces)) {
    if (entry.isDirectory() && uuid.test(entry.name)) folders.add(join(workspaces, entry.name))
  }
  if (!folders.size) return []
  const root = await realpath(workspaces)
  if (root !== workspaces) {
    for (const cwd of [...folders]) folders.add(join(root, basename(cwd)))
  }
  signal.throwIfAborted()
  const entries = agent === 'codex' ? await codexSessions(file, root, [...folders], signal)
    : agent === 'opencode' ? await openCodeSessions(file, root, signal)
    : await fileSessions(agent, folders, signal)
  const result = new Map<string, SessionSummary>()
  for (const entry of entries.sort((a, b) => b.updated - a.updated)) {
    if (!folders.has(entry.cwd) || !validSessionId(agent, entry.id) || result.has(entry.id)) continue
    if (Number.isNaN(new Date(entry.updated).getTime())) continue
    const title = entry.title.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 180)
    result.set(entry.id, { ...entry, cwd: join(workspaces, basename(entry.cwd)), title })
    if (result.size === 100) break
  }
  return [...result.values()]
}
