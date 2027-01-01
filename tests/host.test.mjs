import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, writeFile, rm, stat, symlink, utimes } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { tools } from '../host/tools.ts'
import { openCodeConfig } from '../host/opencode.ts'
import { serveUserCss } from '../host/usercss.ts'
import activate from '../dist/host/pi.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const id = '45bf4d46-c45d-4c04-b150-48d3208931ba'
const styleId = 'c0d0ab58-fecd-4e78-b6c1-7088d2b1f733'
const css = 'h1 { color: red }'
const create = { contextId: id, name: 'Title', css, enabled: true, scope: 'page' }
const update = { ...create, styleId, enabled: false, scope: 'site' }
const merge = { contextId: id, styleIds: [styleId, 'db7c21cc-55e8-4510-b23e-8ced9679dbb9'], name: 'Site', enabled: true, scope: 'site' }
const cases = [
  ['read_page', { offset: 32 }, { action: 'read', offset: 32 }],
  ['click', { selector: '#open' }, { action: 'click', target: '#open' }],
  ['navigate', { url: 'https://rh.test/' }, { action: 'navigate', target: 'https://rh.test/' }],
  ['open_tab', { url: 'https://rh.test/?q=PLA' }, { action: 'open_tab', target: 'https://rh.test/?q=PLA' }],
  ['get_selection', {}, { action: 'selection' }],
  ['style.inspect', { selector: 'h1' }, { action: 'style.inspect', target: 'h1' }],
  ['style.list', {}, { action: 'style.list' }],
  ['style.get', { styleId }, { action: 'style.get', target: styleId }],
  ['style.create', create, { action: 'style.create', ...create }],
  ['style.update', update, { action: 'style.update', ...update }],
  ['style.delete', { contextId: id, styleId }, { action: 'style.delete', contextId: id, styleId }],
  ['style.merge', merge, { action: 'style.merge', ...merge }],
  ['style.preview', { contextId: id, name: 'Title', css, scope: 'page' },
    { action: 'style.preview', target: id, name: 'Title', input: css, scope: 'page' }],
  ['style.save', { previewId: id, scope: 'page' }, { action: 'style.save', target: id, scope: 'page' }],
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
  assert.match(prompt, /one theme per site.*scope=page only if asked explicitly/)
  assert.match(prompt, /style\.list.*style\.get.*style\.update.*style\.merge/)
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
    if ('scope' in args) {
      for (const input of [schema, params]) {
        assert.deepEqual(input.properties.scope.enum, ['site', 'page'])
        assert.ok(!input.required.includes('scope'))
        assert.match(input.properties.scope.description, /only if the user explicitly requests/)
      }
    }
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
    ['style.list', { origin: 'https://other.test' }],
    ['style.get', { styleId: 'stale' }],
    ['style.create', { ...create, css: 'p'.repeat(65537) }],
    ['style.create', { ...create, name: ' ' }],
    ['style.update', { ...update, enabled: 'true' }],
    ['style.update', { ...update, scope: 'section' }],
    ['style.update', { ...update, url: 'https://other.test' }],
    ['style.delete', { styleId }],
    ['style.merge', { ...merge, styleIds: [styleId] }],
    ['style.merge', { ...merge, styleIds: [styleId, styleId] }],
    ['style.preview', { name: 'Title', css }],
    ['style.preview', { name: 'Title', contextId: id, css, scope: 'all' }],
    ['style.save', { previewId: id, scope: 'page', url: 'https://other.test/path' }],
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

test('Native Messaging → PTY → MCP для новых и возобновлённых сессий', { timeout: 45000 }, async (t) => {
  const root = await mkdtemp(resolve('.test-host-'))
  const agents = ['codex', 'claude', 'pi', 'opencode']
  for (const agent of agents) {
    await writeFile(
      join(root, agent),
      `#!/bin/sh
if [ "$1" = app-server ]; then
  IFS= read -r init
  printf '%s\\n' '{"id":0,"result":{"userAgent":"fake"}}'
  IFS= read -r ready
  IFS= read -r query
  printf '%s\\n' "$init" "$ready" "$query" > "$HOME/list-request"
  IFS= read -r sessions < "$HOME/codex-threads"
  printf '%s\\n' "$sessions"
  exit 0
fi
if [ "$*" = "session list --format json" ]; then
  IFS= read -r sessions < "$HOME/sessions"
  if [ "$sessions" = "fail" ]; then
    echo "private conversation from stderr" >&2
    exit 7
  fi
  printf '%s\\n' "$sessions"
  exit 0
fi
printf '%s\\n' "$@" > "$HOME/args"
printf '%s\\n' "$OPENCODE_CONFIG_CONTENT" > "$HOME/config"
pwd > "$HOME/cwd"
printf 'BRIDGE %s %s\\n' "$RIGHTHAND_SOCKET" "$RIGHTHAND_SESSION"
read value
echo "reply $value"
`,
      { mode: 0o700 },
    )
  }
  const host = spawn(process.execPath, ['dist/host/native.js'], {
    env: { HOME: root, PATH: root, OPENCODE_CONFIG_CONTENT: '{}' },
  })
  let errors = ''
  host.stderr.setEncoding('utf8').on('data', (data) => { errors += data })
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
  const hello = await next('agents')
  assert.deepEqual(hello.agents, agents)
  assert.equal(hello.resume, true)
  assert.equal(hello.sessionList, true)
  assert.equal(hello.styleBackup, true)
  await t.test('Копия тем больше одного кадра, независимые изменения и защита повреждённого файла', async () => {
    const file = join(root, '.local/righthand/styles.json')
    const sync = async (styles, changed, restore = false, status = 'done') => {
      const id = crypto.randomUUID()
      if (Array.isArray(changed)) changed = Object.fromEntries(changed.map((key) => [key, 'all']))
      send({ type: 'styleBackup', id, styles, changed, restore })
      const restored = []
      for (;;) {
        const reply = await next('styleBackup')
        assert.equal(reply.id, id)
        assert.ok(Buffer.byteLength(JSON.stringify(reply)) < 1024 * 1024)
        if (reply.status !== 'style') {
          assert.equal(reply.status, status)
          return restored
        }
        restored.push(reply.style)
      }
    }
    assert.deepEqual(await sync([], [], true), [])
    await assert.rejects(stat(file), { code: 'ENOENT' })
    const entries = Array.from({ length: 18 }, (_, i) => ({
      id: crypto.randomUUID(), name: 'Theme ' + i, url: 'https://test.example/', scope: 'site',
      css: '/*' + 'x'.repeat(62000) + '*/ body { color: silver !important; }', enabled: i % 2 === 0,
    }))
    assert.ok(Buffer.byteLength(JSON.stringify(entries)) > 1024 * 1024)
    assert.deepEqual(await sync(entries, entries.map((style) => style.id)), [])
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.deepEqual(await sync([], [], true), entries)
    const [first, second] = entries
    await sync([{ ...second, enabled: true }], [first.id, second.id])
    await sync(entries, [])
    const remaining = await sync([], [], true)
    assert.equal(remaining.length, entries.length - 1)
    assert.deepEqual(remaining[0], { ...second, enabled: true })
    const good = await readFile(file, 'utf8')
    await sync([{ ...second, url: 'file:///tmp/' }], [second.id], false, 'error')
    assert.equal(await readFile(file, 'utf8'), good)
    for (const bad of ['{', '{"version":2,"styles":[]}', JSON.stringify({ version: 1, styles: [first, first] })]) {
      await writeFile(file, bad)
      await sync([], [], true, 'error')
      await sync([first], [first.id], false, 'error')
      assert.equal(await readFile(file, 'utf8'), bad)
    }
    await writeFile(file, good)
    await sync([], entries.map(({ id }) => id))
    assert.deepEqual(await sync([], [], true), [])

    const original = entries.slice(0, 3).map((style) => ({ ...style, css: 'h1 {color:red}' }))
    const [a, b, c] = original
    await sync(original, original.map(({ id }) => id))
    const merged = { ...a, id: crypto.randomUUID(), name: 'Merged' }
    const updated = { ...c, css: 'h1 {color:blue}' }
    await sync([merged], { [a.id]: 'all', [b.id]: 'all', [merged.id]: { replaces: [crypto.randomUUID(), b.id] } })
    assert.deepEqual(await sync([], [], true), [merged, c])
    await sync([merged, updated], { [c.id]: ['css'] })
    const another = { ...a, id: crypto.randomUUID(), url: 'https://other.example/' }
    await sync([a, b, { ...c, enabled: false }, another], { [another.id]: 'all', [c.id]: ['enabled'] })
    const afterMerge = [merged, { ...updated, enabled: false }, another]
    assert.deepEqual(await sync([], [], true), afterMerge)

    const lock = join(root, '.local/righthand/.styles.lock')
    const abandoned = join(lock, crypto.randomUUID())
    await mkdir(lock)
    await writeFile(abandoned, '{')
    await utimes(abandoned, 1, 1)
    const simultaneous = [a, b].map((item) => {
      const { id } = item
      send({ type: 'styleBackup', id, styles: [item], changed: { [id]: 'all' }, restore: false })
      return id
    })
    const replies = [await next('styleBackup'), await next('styleBackup')]
    assert.deepEqual(replies.map((reply) => reply.id).sort(), simultaneous.sort())
    assert.ok(replies.every((reply) => reply.status === 'done'))
    const combined = await sync([], [], true)
    assert.deepEqual(combined.slice(0, 3), afterMerge)
    assert.deepEqual(new Set(combined.slice(3)), new Set([a, b]))
    const final = { ...a, id: crypto.randomUUID(), name: 'Final' }
    const edits = {
      [merged.id]: 'all', [c.id]: 'all', [final.id]: { replaces: [c.id, crypto.randomUUID()] },
    }
    await sync([final], edits)
    await sync([final], edits)
    assert.deepEqual(await sync([], [], true), [final, ...combined.slice(2)])
  })
  send({ type: 'start', agent: 'codex', cwd: 'relative' })
  assert.equal((await next('startError')).reason, 'absolutePath')
  send({ type: 'resume', agent: 'claude', cwd: join(root, 'missing') })
  assert.equal((await next('startError')).reason, 'directoryRequired')
  send({ type: 'resume', agent: 'opencode', cwd: '' })
  assert.equal((await next('startError')).reason, 'openCodeTarget')
  for (const [agent, invalid] of [
    ['codex', '--last'], ['pi', '/tmp/other.jsonl'], ['claude', ['--resume']], ['opencode', 'ses_ a'],
  ]) {
    send({ type: 'resume', agent, cwd: '', id: invalid })
    assert.equal((await next('startError')).reason, 'invalidSessionId')
  }
  const workspaces = join(root, '.local/righthand/workspace')
  const newFolders = new Set()
  const bridgeIds = new Set()
  const openCodeId = 'ses_BW27MASC5M'
  const history = join(root, 'sessions')
  const latest = { type: 'resume', agent: 'opencode', cwd: root }
  await writeFile(history, '')
  send(latest)
  assert.equal((await next('startError')).reason, 'openCodeNoSession')
  await writeFile(history, 'private conversation title')
  send(latest)
  assert.equal((await next('startError')).reason, 'openCodeListFailed')
  await t.waitFor(() => assert.match(errors, /invalid session metadata/))
  await writeFile(history, 'fail')
  send(latest)
  assert.equal((await next('startError')).reason, 'openCodeListFailed')
  await t.waitFor(() => assert.match(errors, /session list exited with 7/))
  assert.doesNotMatch(errors, /private conversation/)
  const other = { id: 'ses_other', directory: join(root, 'other'), updated: 9 }
  await writeFile(history, JSON.stringify([other]))
  send(latest)
  assert.equal((await next('startError')).reason, 'openCodeNoSession')
  await writeFile(history, JSON.stringify([
    other,
    { id: openCodeId, directory: root, updated: 2 },
    { id: 'ses_latest', directory: root, updated: 5 },
  ]))
  for (const [agent, cwd, resumeArgs, conversationId] of [
    ['codex', ''],
    ['claude', root],
    ['pi', ''],
    ['opencode', ''],
    ['codex', root],
    ['codex', '', ['-c', 'tui.resume_cwd="session"', 'resume', '--all']],
    ['codex', root, ['resume']],
    ['codex', '', ['-c', 'tui.resume_cwd="session"', 'resume', id], id],
    ['claude', root, ['--resume']],
    ['claude', root, ['--resume', id], id],
    ['pi', root, ['--resume']],
    ['pi', root, ['--session', id], id],
    ['opencode', root, ['--session', 'ses_latest']],
    ['opencode', root, ['--session', openCodeId], openCodeId],
    ['opencode', '', ['--session', openCodeId], openCodeId],
  ]) {
    send({ type: resumeArgs ? 'resume' : 'start', agent, cwd, id: conversationId })
    const session = await next('started')
    assert.equal(session.agent, agent)
    assert.equal(session.resumed, !!resumeArgs)
    if (cwd) assert.equal(session.cwd, cwd)
    else if (resumeArgs) assert.equal(session.cwd, workspaces)
    else {
      assert.ok(session.cwd.startsWith(workspaces + '/'))
      assert(!newFolders.has(session.cwd))
      newFolders.add(session.cwd)
    }
    let output = ''
    while (!output.includes('\n')) output += (await next('data')).data
    assert.match(output.trim(), /^BRIDGE \S+ \S+$/)
    assert.equal((await readFile(join(root, 'cwd'), 'utf8')).trim(), session.cwd)
    send({ type: 'resume', agent, cwd })
    assert.equal((await next('startError')).reason, 'agentRunning')
    const args = (await readFile(join(root, 'args'), 'utf8')).trim().split('\n').filter(Boolean)
    if (resumeArgs) assert.deepEqual(args.splice(-resumeArgs.length), resumeArgs)
    const command = [process.execPath, resolve('dist/host/mcp.js'), ...output.trim().split(' ').slice(1)]
    assert(!bridgeIds.has(command.at(-1)))
    assert.notEqual(command.at(-1), conversationId)
    bridgeIds.add(command.at(-1))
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
  assert.equal((await readdir(workspaces)).length, newFolders.size)
  await t.test('Список ограничен рабочими папками RightHand и не содержит сообщений или ключей MCP', async () => {
    const [cwd, older] = newFolders
    const second = crypto.randomUUID()
    const outside = join(root, 'unrelated-project')
    const link = join(workspaces, crypto.randomUUID())
    await mkdir(outside)
    await symlink(outside, link)
    const list = async (agent, fail = false) => {
      const requestId = crypto.randomUUID()
      send({ type: 'listSessions', agent, requestId })
      const reply = await next('sessions')
      assert.equal(reply.requestId, requestId)
      assert.equal(reply.agent, agent)
      assert.doesNotMatch(JSON.stringify(reply), /private|unrelated-project/)
      for (const token of bridgeIds) assert.ok(!JSON.stringify(reply).includes(token))
      if (fail) assert.equal(reply.error, 'sessionListFailed')
      else assert.ok(Array.isArray(reply.sessions))
      return reply.sessions
    }

    const threads = join(root, 'codex-threads')
    await writeFile(threads, JSON.stringify({ id: 1, result: { data: [
      { id, cwd: older, preview: 'The first\n  request', updatedAt: 123 },
      { id: second, cwd, name: 'Compare domains', preview: 'private prompt', updatedAt: 456 },
      { id: crypto.randomUUID(), cwd: outside, preview: 'private', updatedAt: 490 },
      { id: crypto.randomUUID(), cwd: link, preview: 'private', updatedAt: 500 },
      { id: crypto.randomUUID(), cwd, preview: 'private', updatedAt: 1e17 },
      { id: '--last', cwd, preview: 'private', updatedAt: 510 },
    ] } }))
    assert.deepEqual(await list('codex'), [
      { id: second, title: 'Compare domains', cwd, updated: 456000 },
      { id, title: 'The first request', cwd: older, updated: 123000 },
    ])
    const requests = (await readFile(join(root, 'list-request'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(requests.map(({ method }) => method), ['initialize', 'initialized', 'thread/list'])
    assert.deepEqual(new Set(requests[2].params.cwd), newFolders)
    send({ type: 'resume', agent: 'codex', cwd: link, id })
    assert.equal((await next('startError')).reason, 'directoryRequired')
    await writeFile(threads, 'private unexpected output')
    await list('codex', true)

    const claude = join(root, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    const pi = join(root, '.pi/agent/sessions', '--' + older.slice(1).replaceAll('/', '-') + '--')
    const log = async (folder, filename, data) => {
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, filename + '.jsonl'), data.map((item) => JSON.stringify(item)).join('\n') + '\n{"partial":')
    }
    await log(claude, id, [
      { type: 'user', sessionId: id, cwd, isMeta: true, message: { role: 'user', content: 'private setup' } },
      { type: 'user', sessionId: id, cwd, message: { role: 'user', content: 'private prompt' } },
      { type: 'assistant', cwd, message: { role: 'assistant', content: 'private'.repeat(40000) } },
      { type: 'custom-title', sessionId: id, customTitle: 'Подбор домена' },
    ])
    await log(claude, second, [{ type: 'user', cwd: outside, message: { role: 'user', content: 'private' } }])
    const claudeResult = await list('claude')
    assert.deepEqual(claudeResult, [{ id, cwd, title: 'Подбор домена', updated: claudeResult[0].updated }])
    assert.ok(claudeResult[0].updated > 0)
    await log(pi, 'date_' + second, [
      { type: 'session', id: second, cwd: older },
      { type: 'message', message: { role: 'user', content: [
        { type: 'image', data: 'private' }, { type: 'text', text: 'Search for Pi' },
      ] } },
      { type: 'message', message: { role: 'assistant', content: 'private answer' } },
    ])
    const piResult = await list('pi')
    assert.deepEqual(piResult, [{ id: second, cwd: older, title: 'Search for Pi', updated: piResult[0].updated }])
    await log(pi, 'date_' + id, [
      { type: 'session', id, cwd: older },
      { type: 'message', message: { role: 'user', content: [{ type: 'image', data: 'private'.repeat(40000) }] } },
    ])
    const untitled = (await list('pi')).find((session) => session.id === id)
    assert.equal(untitled?.title, '')
    assert.equal(untitled.cwd, older)
    await writeFile(history, JSON.stringify([
      { id: 'ses_outside', directory: outside, updated: 5, title: 'private' },
      { id: 'ses_righthand', directory: cwd, updated: 3, title: 'Saved theme' },
    ]))
    assert.deepEqual(await list('opencode'), [{ id: 'ses_righthand', cwd, updated: 3, title: 'Saved theme' }])
    assert.doesNotMatch(errors, /private/)
  })
})
