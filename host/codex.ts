import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import pkg from '../package.json' with { type: 'json' }
import type { SessionSummary } from '../protocol.js'

const threads = z.object({
  data: z.array(z.object({
    id: z.string(),
    cwd: z.string(),
    name: z.string().nullish(),
    preview: z.string().optional(),
    updatedAt: z.number(),
  })),
})

// thread/list returns metadata without starting a conversation or replaying its messages.
export function codexSessions(
  file: string, cwd: string, folders: string[], signal: AbortSignal,
): Promise<SessionSummary[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['app-server'], { cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    const lines = createInterface({ input: child.stdout })
    let finished = false
    function finish(sessions?: SessionSummary[]) {
      if (finished) return
      finished = true
      signal.removeEventListener('abort', fail)
      lines.close()
      child.stdin.end()
      child.kill()
      if (sessions) resolve(sessions)
      else reject(Error('Codex session list unavailable'))
    }
    const fail = () => finish()
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n')
    child.on('error', fail).on('close', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    signal.addEventListener('abort', fail, { once: true })
    if (signal.aborted) return fail()
    let initialized = false
    lines.on('line', (line) => {
      if (finished) return
      try {
        const response = JSON.parse(line)
        if (response.id !== (initialized ? 1 : 0)) return
        if (!response.result) return fail()
        if (!initialized) {
          initialized = true
          send({ method: 'initialized', params: {} })
          send({
            method: 'thread/list', id: 1,
            params: { cwd: folders, sortKey: 'updated_at', sourceKinds: ['cli'], limit: 100 },
          })
          return
        }
        finish(threads.parse(response.result).data.map(({ id, cwd, name, preview, updatedAt }) => ({
          id, cwd, title: name?.trim() || preview || '', updated: updatedAt * 1000,
        })))
      } catch {
        fail()
      }
    })
    send({ method: 'initialize', id: 0, params: { clientInfo: { name: pkg.name, version: pkg.version } } })
  })
}
