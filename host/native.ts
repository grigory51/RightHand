import { accessSync, constants, mkdirSync, mkdtempSync, statSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { createServer, type Socket } from 'node:net'
import { randomUUID } from 'node:crypto'
import { spawn, type IPty } from 'node-pty'
import { openCodeConfig } from './opencode.js'
import { serveUserCss } from './usercss.js'
import { agentNames, actions, type Client, type Server, type Agent, type Request } from '../protocol.js'

function send(message: Server) {
  const payload = Buffer.from(JSON.stringify(message))
  const header = Buffer.alloc(4)
  header.writeUInt32LE(payload.length)
  if (!process.stdout.write(Buffer.concat([header, payload]))) terminal?.pause()
}
process.stdout.on('drain', () => terminal?.resume())
const available = new Map<Agent, string>()
for (const name of agentNames) {
  for (const dir of process.env.PATH?.split(':') ?? []) {
    if (!isAbsolute(dir)) continue
    const file = join(dir, name)
    try {
      accessSync(file, constants.X_OK)
      if (!statSync(file).isFile()) continue
    } catch (error) {
      if (['EACCES', 'ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) continue
      throw error
    }
    available.set(name, file)
    break
  }
}
let sessionId = ''
let terminal: IPty | undefined
let styleLink: Awaited<ReturnType<typeof serveUserCss>> | undefined
const pending = new Map<string, Socket>()
const dir = mkdtempSync('/tmp/righthand-')
const socketPath = join(dir, 'browser.sock')
const bridge = createServer((socket) => {
  const id = randomUUID()
  let data = ''
  socket.setTimeout(50000, () => socket.destroy())
  socket.on('error', console.error).on('close', () => pending.delete(id))
  socket.setEncoding('utf8').on('data', (chunk) => {
    if (pending.has(id)) return
    data += chunk
    // Escaping a saved stylesheet in the JSON envelope can more than double its size.
    if (data.length > 400000) return socket.destroy()
    if (!data.includes('\n')) return
    try {
      const { request, session }: { request: Request; session: string } = JSON.parse(data)
      if (session !== sessionId) throw Error('Expired session')
      if (!terminal || !actions.includes(request.action)) throw Error('Invalid browser call')
      pending.set(id, socket)
      send({ type: 'tool', id, request })
    } catch (error) {
      socket.end(JSON.stringify({ error: String(error) }))
    }
  })
})
function start(agent: Agent, folder: string) {
  if (terminal) return send({ type: 'startError', reason: 'agentRunning' })
  const file = available.get(agent)
  if (!file) return send({ type: 'startError', reason: 'agentMissing' })
  const cwd = folder || join(homedir(), '.local/righthand/workspace', randomUUID())
  if (!isAbsolute(cwd)) return send({ type: 'startError', reason: 'absolutePath' })
  if (!folder) mkdirSync(cwd, { recursive: true, mode: 0o700 })
  if (!statSync(cwd).isDirectory()) return send({ type: 'startError', reason: 'directoryRequired' })
  const command = process.execPath
  const instructions = join(import.meta.dirname, 'instructions.md')
  sessionId = randomUUID()
  const args = [join(import.meta.dirname, 'mcp.js'), socketPath, sessionId]
  const flags = {
    codex: [
      '-c',
      'mcp_servers.righthand.command=' + JSON.stringify(command),
      '-c',
      'mcp_servers.righthand.args=' + JSON.stringify(args),
    ],
    claude: [
      '--mcp-config',
      JSON.stringify({ mcpServers: { righthand: { command, args } } }),
      '--append-system-prompt-file',
      instructions,
    ],
    pi: ['-e', join(import.meta.dirname, 'pi.js'), '--append-system-prompt', instructions],
    opencode: [],
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    RIGHTHAND_SOCKET: socketPath,
    RIGHTHAND_SESSION: sessionId,
  }
  if (agent === 'opencode')
    env.OPENCODE_CONFIG_CONTENT = openCodeConfig(
      env.OPENCODE_CONFIG_CONTENT,
      [command, ...args],
      instructions,
    )
  delete env.CLAUDECODE
  terminal = spawn(file, flags[agent], { name: env.TERM, cwd, env, cols: 80, rows: 24 })
  terminal.onData((data) => send({ type: 'data', data }))
  terminal.onExit(({ exitCode }) => {
    terminal = undefined
    sessionId = ''
    styleLink?.close()
    styleLink = undefined
    for (const socket of pending.values()) socket.destroy()
    send({ type: 'exit', code: exitCode })
  })
  send({ type: 'started', agent, cwd })
}
function receive(message: Client) {
  switch (message.type) {
    case 'usercss': {
      const current = sessionId
      void serveUserCss(message.css).then((link) => {
        if (sessionId !== current) {
          link.close()
          throw Error('Session changed')
        }
        styleLink?.close()
        styleLink = link
        send({ type: 'usercss', id: message.id, url: link.url })
      }).catch((error) => send({ type: 'usercss', id: message.id, error: String(error) }))
      return
    }
    case 'start':
      return start(message.agent, message.cwd)
    case 'input':
      return terminal?.write(message.data)
    case 'resize':
      if (message.cols >= 2 && message.rows >= 1 && message.cols <= 1000 && message.rows <= 500)
        terminal?.resize(message.cols, message.rows)
      return
    case 'stop':
      return terminal?.kill()
    case 'result':
      pending.get(message.id)?.end(JSON.stringify(message.result))
      pending.delete(message.id)
  }
}
let buffer = Buffer.alloc(0)
bridge.listen(socketPath, () => {
  send({ type: 'agents', agents: [...available.keys()], styles: 'crud' })
  process.stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE()
      if (length > 8000000) process.exit(1)
      if (buffer.length < length + 4) return
      const payload = buffer.subarray(4, length + 4)
      buffer = buffer.subarray(length + 4)
      try {
        receive(JSON.parse(payload.toString()))
      } catch (error) {
        console.error(error)
        send({ type: 'error', error: String(error) })
      }
    }
  })
})
process.stdin.on('end', () => process.exit())
process.on('SIGTERM', () => process.exit())
process.on('exit', () => {
  terminal?.kill()
  rmSync(dir, { recursive: true, force: true })
})
