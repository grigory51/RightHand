import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const config = z.looseObject({
  mcp: z.record(z.string(), z.unknown()).optional(),
  instructions: z.array(z.string()).default([]),
})

export const openCodeSessionId = /^ses_[a-zA-Z0-9_-]{1,128}$/
const sessions = z.array(z.object({
  id: z.string().regex(openCodeSessionId),
  directory: z.string(),
  updated: z.number(),
}))

export function latestOpenCodeSession(file: string, cwd: string): string | undefined {
  // OpenCode's project can include multiple RightHand workspaces. Resume only an exact directory match.
  const { stdout, status, signal, error } = spawnSync(file, ['session', 'list', '--format', 'json'], {
    cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (error) throw error
  // Both output streams can contain conversation titles.
  if (status !== 0) throw Error(`opencode session list exited with ${signal ?? status}`)
  let data: unknown
  try {
    data = JSON.parse(stdout.trim() || '[]')
  } catch {
    throw Error('OpenCode returned invalid session metadata')
  }
  const entries = sessions.parse(data)
  const folder = realpathSync(cwd)
  const path = resolve(cwd)
  return entries
    .filter(({ directory }) => directory === folder || directory === path)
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
