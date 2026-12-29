import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { tools } from '../host/tools.ts'
import { openCodeConfig } from '../host/opencode.ts'
import activate from '../dist/host/pi.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const cases = [
  ['read_page', { offset: 32 }, { action: 'read', offset: 32 }],
  ['click', { selector: '#open' }, { action: 'click', target: '#open' }],
  ['navigate', { url: 'https://rh.test/' }, { action: 'navigate', target: 'https://rh.test/' }],
  ['get_selection', {}, { action: 'selection' }],
  ['list_tabs', {}, { action: 'tabs' }],
  ['switch_tab', { tabId: 7 }, { action: 'focus', target: '7' }],
  ['screenshot', {}, { action: 'screenshot' }],
  ['console', {}, { action: 'console' }],
  ['network', {}, { action: 'network' }],
  ['evaluate', { expression: 'document.title' }, { action: 'evaluate', target: 'document.title' }],
  ['list_webmcp_tools', {}, { action: 'web_tools' }],
  [
    'call_webmcp_tool',
    { name: 'find', input: { n: 1 } },
    { action: 'web_call', target: 'find', input: '{"n":1}' },
  ],
]

test('OpenCode добавляет локальный MCP к настройкам сессии', () => {
  const command = ['/Node JS/node', '/Right Hand/mcp.js', '/tmp/browser.sock', 'session']
  const righthand = { type: 'local', command, enabled: true }
  assert.deepEqual(JSON.parse(openCodeConfig(undefined, command)), { mcp: { righthand } })
  const existing = {
    model: 'provider/model',
    mcp: { other: { type: 'remote', url: 'https://rh.test/' }, righthand: { enabled: false } },
  }
  assert.deepEqual(JSON.parse(openCodeConfig(JSON.stringify(existing), command)), {
    model: existing.model,
    mcp: { other: existing.mcp.other, righthand },
  })
  assert.throws(() => openCodeConfig('{', command))
  assert.throws(() => openCodeConfig('{"mcp":[]}', command))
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
  const { tools: registered } = await client.listTools()
  const pi = []
  activate({ registerTool: (tool) => pi.push(tool) })
  assert.equal(registered.length, cases.length)
  assert.equal(pi.length, cases.length)
  for (const [name, args, expected] of cases) {
    const schema = registered.find((tool) => tool.name === name).inputSchema
    const params = pi.find((tool) => tool.name === 'righthand_' + name).parameters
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
    ['screenshot', { action: 'read' }],
    ['evaluate', { expression: ' ' }],
    ['call_webmcp_tool', { name: 'find', input: 'bad' }],
  ]) {
    const result = await client.callTool({ name, arguments: args })
    assert.equal(result.isError, true, name)
    assert.match(result.content[0].text, /invalid|validation/i, name)
  }
})

test('Native Messaging → PTY → MCP → ответ расширения', { timeout: 15000 }, async (t) => {
  const root = await mkdtemp(resolve('.test-host-'))
  const cli = join(root, 'codex')
  await writeFile(
    cli,
    '#!/bin/sh\nprintf "BRIDGE %s %s\\n" "$RIGHTHAND_SOCKET" "$RIGHTHAND_SESSION"\nread value\necho "reply $value"\n',
    { mode: 0o700 },
  )
  await writeFile(
    join(root, 'opencode'),
    '#!/bin/sh\nprintf "%s\\n" "$OPENCODE_CONFIG_CONTENT"\nread value\necho "reply $value"\n',
    { mode: 0o700 },
  )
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
  assert.deepEqual((await next('agents')).agents, ['codex', 'opencode'])
  send({ type: 'start', agent: 'codex', cwd: 'relative' })
  assert.equal((await next('startError')).reason, 'absolutePath')
  let previous
  for (const [agent, cwd] of [
    ['codex', ''],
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
    const command =
      agent === 'opencode'
        ? JSON.parse(output.trim()).mcp.righthand.command
        : [process.execPath, resolve('dist/host/mcp.js'), ...output.trim().split(' ').slice(1)]
    assert.deepEqual(command.slice(0, 2), [process.execPath, resolve('dist/host/mcp.js')])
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
