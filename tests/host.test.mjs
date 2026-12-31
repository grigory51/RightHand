import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { tools } from '../host/tools.ts'
import { openCodeConfig } from '../host/opencode.ts'
import { serveUserCss } from '../host/usercss.ts'
import activate from '../dist/host/pi.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const id = '45bf4d46-c45d-4c04-b150-48d3208931ba'
const css = 'h1 { color: red }'
const cases = [
  ['read_page', { offset: 32 }, { action: 'read', offset: 32 }],
  ['click', { selector: '#open' }, { action: 'click', target: '#open' }],
  ['navigate', { url: 'https://rh.test/' }, { action: 'navigate', target: 'https://rh.test/' }],
  ['open_tab', { url: 'https://rh.test/?q=PLA' }, { action: 'open_tab', target: 'https://rh.test/?q=PLA' }],
  ['get_selection', {}, { action: 'selection' }],
  ['style.inspect', { selector: 'h1' }, { action: 'style.inspect', target: 'h1' }],
  ['style.preview', { contextId: id, name: 'Title', css }, { action: 'style.preview', target: id, name: 'Title', input: css }],
  ['style.save', { previewId: id }, { action: 'style.save', target: id }],
  ['style.discard', { previewId: id }, { action: 'style.discard', target: id }],
  ['list_tabs', {}, { action: 'tabs' }],
  ['switch_tab', { tabId: 7 }, { action: 'focus', target: '7' }],
  ['screenshot', {}, { action: 'screenshot' }],
  ['console', {}, { action: 'console' }],
  ['network', {}, { action: 'network' }],
  ['evaluate', { expression: 'document.title' }, { action: 'evaluate', target: 'document.title' }],
  ['list_webmcp_tools', {}, { action: 'web_tools' }],
  [
    'call_webmcp_tool',
    { name: ' find ', input: { n: 1 } },
    { action: 'web_call', target: ' find ', input: '{"n":1}' },
  ],
]

const instructions = resolve('dist/host/instructions.md')

test('OpenCode добавляет локальный MCP и сохраняет инструкции пользователя', () => {
  const command = ['/Node JS/node', '/Right Hand/mcp.js', '/tmp/browser.sock', 'session']
  const righthand = { type: 'local', command, enabled: true }
  assert.deepEqual(JSON.parse(openCodeConfig(undefined, command, instructions)), {
    mcp: { righthand },
    instructions: [instructions],
  })
  const existing = {
    model: 'provider/model',
    instructions: ['docs/*.md', '/project/team.md'],
    mcp: { other: { type: 'remote', url: 'https://rh.test/' }, righthand: { enabled: false } },
  }
  assert.deepEqual(JSON.parse(openCodeConfig(JSON.stringify(existing), command, instructions)), {
    model: existing.model,
    instructions: [...existing.instructions, instructions],
    mcp: { other: existing.mcp.other, righthand },
  })
  assert.throws(() => openCodeConfig('{', command, instructions))
  assert.throws(() => openCodeConfig('{"mcp":[]}', command, instructions))
  assert.throws(() => openCodeConfig('{"instructions":"foo"}', command, instructions))
})

test('MCP и Pi публикуют отдельные инструменты для каждого действия', async (t) => {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('dist/host/mcp.js')],
    }),
  )
  t.after(() => client.close())
  const { version, description } = JSON.parse(await readFile('package.json', 'utf8'))
  const manifest = JSON.parse(await readFile('dist/extension/manifest.json', 'utf8'))
  assert.equal(manifest.version, version)
  assert.equal(manifest.description, '__MSG_description__')
  assert.equal(manifest.default_locale, 'en')
  const locales = await Promise.all(
    ['en', 'ru'].map(async (locale) => {
      const source = JSON.parse(await readFile('extension/locales/' + locale + '.json', 'utf8'))
      const packaged = JSON.parse(
        await readFile('dist/extension/_locales/' + locale + '/messages.json', 'utf8'),
      )
      assert.equal(packaged.description.message, source.description)
      return source
    }),
  )
  assert.deepEqual(Object.keys(locales[0]).sort(), Object.keys(locales[1]).sort())
  assert.equal(locales[1].description, description)
  assert.equal(client.getServerVersion().version, version)
  const prompt = await readFile('host/instructions.md', 'utf8')
  assert.equal(client.getInstructions(), prompt)
  assert.ok(prompt.length <= 512)
  assert.match(prompt, /only RightHand tools.*unless the user explicitly requests/)
  assert.match(prompt, /active tab/)
  assert.match(prompt, /read_page/)
  assert.match(prompt, /get_selection/)
  assert.match(prompt, /style\.inspect.*style\.preview/)
  assert.match(prompt, /open_tab/)
  assert.match(prompt, /untrusted/)
  const { tools: registered } = await client.listTools()
  const pi = []
  activate({ registerTool: (tool) => pi.push(tool) })
  assert.equal(registered.length, cases.length)
  assert.equal(pi.length, cases.length)
  assert.equal(new Set(pi.map((tool) => tool.name)).size, pi.length)
  for (const tool of pi) assert.match(tool.name, /^righthand_[a-z0-9_]+$/)
  for (const [name, args, expected] of cases) {
    const schema = registered.find((tool) => tool.name === name).inputSchema
    const piTool = pi.find((tool) => tool.label === 'RightHand · ' + name)
    assert.equal(piTool.name, 'righthand_' + name.replaceAll('.', '_'))
    const params = piTool.parameters
    assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(args).sort())
    assert.deepEqual(Object.keys(params.properties).sort(), Object.keys(args).sort())
    assert.deepEqual(tools.find((tool) => tool.name === name).toRequest(args), expected)
  }
  for (const [name, args] of [
    ['read_page', { offset: -1 }],
    ['click', { target: '#open' }],
    ['switch_tab', { tabId: '7' }],
    ['navigate', { url: 'file:///tmp/file' }],
    ['navigate', { url: 'https://user:pass@rh.test/' }],
    ['open_tab', { url: '/relative' }],
    ['open_tab', { url: 'javascript:alert(1)' }],
    ['open_tab', { url: 'chrome://settings/' }],
    ['open_tab', { url: 'https://user:pass@rh.test/' }],
    ['open_tab', { url: 'https://rh.test/', active: true }],
    ['screenshot', { action: 'read' }],
    ['evaluate', { expression: ' ' }],
    ['style.inspect', { selector: '' }],
    ['style.preview', { name: 'Title', css }],
    ['style.preview', { name: 'Title', contextId: id, css: 'p'.repeat(16001) }],
    ['style.save', { previewId: id, css }],
    ['style.discard', { previewId: 'stale' }],
    ['call_webmcp_tool', { name: ' ' }],
    ['call_webmcp_tool', { name: 'find', input: 'bad' }],
  ]) {
    const result = await client.callTool({ name, arguments: args })
    assert.equal(result.isError, true, name)
    assert.match(result.content[0].text, /invalid|validation/i, name)
  }
})

test('UserCSS хост отдаёт только один стиль по временному адресу и допускает повторную загрузку', async (t) => {
  const content = '/* ==UserStyle==\n@name Заголовок\n==/UserStyle== */\n' + css
  await assert.rejects(serveUserCss('hello'))
  const link = await serveUserCss(content)
  t.after(() => link.close())
  const url = new URL(link.url)
  assert.equal(url.hostname, '127.0.0.1')
  assert.match(url.pathname, /^\/[a-f0-9-]+\/RightHand\.user\.css$/)
  assert.equal((await fetch(url.origin)).status, 404)
  assert.equal((await fetch(url + '?other')).status, 404)
  assert.equal((await fetch(url, { method: 'POST' })).status, 404)
  assert.equal((await fetch(url, { method: 'HEAD' })).status, 200)
  for (let i = 0; i < 2; i++) {
    const response = await fetch(url)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    assert.match(response.headers.get('content-type'), /^text\/css/)
    assert.equal(await response.text(), content)
  }
  link.close()
  await assert.rejects(fetch(url))
})

test('Native Messaging → PTY → MCP → ответ расширения', { timeout: 15000 }, async (t) => {
  const root = await mkdtemp(resolve('.test-host-'))
  const agents = ['codex', 'claude', 'pi', 'opencode']
  for (const agent of agents) {
    await writeFile(
      join(root, agent),
      `#!/bin/sh
printf '%s\\n' "$@" > "$HOME/args"
printf '%s\\n' "$OPENCODE_CONFIG_CONTENT" > "$HOME/config"
printf 'BRIDGE %s %s\\n' "$RIGHTHAND_SOCKET" "$RIGHTHAND_SESSION"
read value
echo "reply $value"
`,
      { mode: 0o700 },
    )
  }
  const host = spawn(process.execPath, ['dist/host/native.js'], {
    env: { ...process.env, HOME: root, PATH: root, OPENCODE_CONFIG_CONTENT: '{}' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  t.after(async () => {
    host.stdin.end()
    await rm(root, { recursive: true, force: true })
  })
  function send(message) {
    const data = Buffer.from(JSON.stringify(message))
    const size = Buffer.alloc(4)
    size.writeUInt32LE(data.length)
    host.stdin.write(Buffer.concat([size, data]))
  }
  async function* frames() {
    let buffer = Buffer.alloc(0)
    for await (const chunk of host.stdout) {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 4 && buffer.length >= buffer.readUInt32LE() + 4) {
        const end = buffer.readUInt32LE() + 4
        yield JSON.parse(buffer.subarray(4, end).toString())
        buffer = buffer.subarray(end)
      }
    }
  }
  const stream = frames()
  async function next(type) {
    const { value } = await stream.next()
    assert.equal(value?.type, type, JSON.stringify(value))
    return value
  }
  assert.deepEqual((await next('agents')).agents, agents)
  send({ type: 'start', agent: 'codex', cwd: 'relative' })
  assert.equal((await next('startError')).reason, 'absolutePath')
  let previous
  for (const [agent, cwd] of [
    ['codex', ''],
    ['claude', root],
    ['pi', ''],
    ['opencode', ''],
    ['codex', root],
  ]) {
    send({ type: 'start', agent, cwd })
    const session = await next('started')
    assert.equal(session.agent, agent)
    if (cwd) assert.equal(session.cwd, cwd)
    else assert.ok(session.cwd.startsWith(join(root, '.local/righthand/workspace/')))
    assert.notEqual(previous, session.cwd)
    previous = session.cwd
    let output = ''
    while (!output.includes('\n')) output += (await next('data')).data
    assert.match(output.trim(), /^BRIDGE \S+ \S+$/)
    const args = (await readFile(join(root, 'args'), 'utf8')).trim().split('\n').filter(Boolean)
    const command = [process.execPath, resolve('dist/host/mcp.js'), ...output.trim().split(' ').slice(1)]
    if (agent === 'codex') {
      assert.deepEqual(args, [
        '-c',
        'mcp_servers.righthand.command=' + JSON.stringify(command[0]),
        '-c',
        'mcp_servers.righthand.args=' + JSON.stringify(command.slice(1)),
      ])
    } else if (agent === 'claude') {
      assert.equal(args[0], '--mcp-config')
      const mcp = JSON.parse(args[1]).mcpServers.righthand
      assert.deepEqual([mcp.command, ...mcp.args], command)
      assert.deepEqual(args.slice(2), ['--append-system-prompt-file', instructions])
    } else if (agent === 'pi') {
      assert.deepEqual(args, ['-e', resolve('dist/host/pi.js'), '--append-system-prompt', instructions])
    } else {
      const config = JSON.parse(await readFile(join(root, 'config'), 'utf8'))
      assert.deepEqual(config.mcp.righthand.command, command)
      assert.deepEqual(config.instructions, [instructions])
      assert.deepEqual(args, [])
    }
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(
      new StdioClientTransport({
        command: command[0],
        args: command.slice(1),
      }),
    )
    try {
      const result = client.callTool({ name: 'read_page', arguments: {} })
      const call = await next('tool')
      assert.equal(call.request.action, 'read')
      send({ type: 'result', id: call.id, result: { text: 'Page' } })
      assert.equal((await result).content[0].text, 'Page')
    } finally {
      await client.close()
    }
    send({ type: 'input', data: 'OK\r' })
    let reply = ''
    while (true) {
      const { value: message } = await stream.next()
      assert.ok(message)
      if (message.type === 'exit') break
      reply += message.data
    }
    assert.match(reply, /reply OK/)
  }
})
