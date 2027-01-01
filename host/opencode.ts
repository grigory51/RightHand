import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { SessionSummary } from '../protocol.js'

const config = z.looseObject({
  mcp: z.record(z.string(), z.unknown()).optional(),
  instructions: z.array(z.string()).default([]),
})

export const openCodeSessionId = /^ses_[a-zA-Z0-9_-]{1,128}$/
const sessions = z.array(z.object({
  id: z.string().regex(openCodeSessionId),
  directory: z.string(),
  updated: z.number(),
  title: z.string().nullish(),
}))

export async function openCodeSessions(file: string, cwd: string, signal?: AbortSignal): Promise<SessionSummary[]> {
  const { stdout } = await promisify(execFile)(file, ['session', 'list', '--format', 'json'], {
    cwd, signal, encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024,
  }).catch((error: NodeJS.ErrnoException) => {
    // Both output streams can contain conversation titles.
    throw Error(`opencode session list exited with ${error.code ?? 'unknown status'}`)
  })
  try {
    return sessions.parse(JSON.parse(stdout.trim() || '[]')).map(({ id, directory, title, updated }) => ({
      id, cwd: directory, title: title ?? '', updated,
    }))
  } catch {
    throw Error('OpenCode returned invalid session metadata')
  }
}

export async function latestOpenCodeSession(file: string, cwd: string): Promise<string | undefined> {
  // OpenCode's project can include multiple RightHand workspaces. Resume only an exact directory match.
  const entries = await openCodeSessions(file, cwd)
  const folder = realpathSync(cwd)
  const path = resolve(cwd)
  return entries
    .filter(({ cwd }) => cwd === folder || cwd === path)
    .sort((a, b) => b.updated - a.updated)[0]?.id
}

export function openCodeConfig(
  existing: string | undefined,
  command: string[],
  instructions: string,
): string {
  const settings = config.parse(JSON.parse(existing || '{}'))
  return JSON.stringify({
    ...settings,
    instructions: [...settings.instructions, instructions],
    mcp: { ...settings.mcp, righthand: { type: 'local', command, enabled: true } },
  })
}
