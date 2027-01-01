import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { chromium } from 'playwright'
import { githubInstaller } from './github-install.mjs'

async function openExtension(t, install, { flags = [], ignoreDefaultArgs, unpacked = false } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'righthand-browser-')))
  let ctx
  t.after(async () => {
    await ctx?.close()
    await rm(home, { recursive: true, force: true })
  })
  const dir = install ? await install(home) : resolve('dist/extension')
  const profile = join(home, process.platform === 'darwin'
    ? 'Library/Application Support/Google/Chrome'
    : '.config/google-chrome')
  ctx = await chromium.launchPersistentContext(profile, {
    env: { ...process.env, HOME: home },
    locale: 'en-US',
    headless: true,
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    ignoreDefaultArgs: unpacked ? ['--disable-extensions'] : ignoreDefaultArgs,
    args: unpacked ? ['--enable-unsafe-extension-debugging'] :
      ['--disable-extensions-except=' + dir, '--load-extension=' + dir, ...flags],
  })
  if (unpacked) {
    // Chrome can only uninstall extensions installed as unpacked, not those forced by command-line flags.
    const cdp = await ctx.browser().newBrowserCDPSession()
    await cdp.send('Extensions.loadUnpacked', { path: dir })
    await cdp.detach()
  }
  const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const id = new URL(worker.url()).hostname
  const panel = await ctx.newPage()
  panel.setDefaultTimeout(6000)
  await panel.setViewportSize({ width: 340, height: 620 })
  await panel.goto('chrome-extension://' + id + '/panel.html', { waitUntil: 'domcontentloaded' })
  return { home, profile, ctx, id, panel }
}

async function openAgent(t, options) {
  const { home, profile, ctx, id, panel } = await openExtension(t, async (home) => {
    await writeFile(join(home, 'codex'), `#!/bin/sh
printf '%s\\n' "$RIGHTHAND_SOCKET" "$RIGHTHAND_SESSION" > "$HOME/bridge"
echo RightHand-GitHub-CLI
read value
`, { mode: 0o700 })
    const install = await githubInstaller(home)
    install()
    return join(home, '.local/righthand/extension')
  }, options)
  const manifest = join(profile, 'NativeMessagingHosts/dev.righthand.host.json')
  const registration = JSON.parse(await readFile(manifest, 'utf8'))
  assert.deepEqual(registration.allowed_origins, ['chrome-extension://' + id + '/'])
  if (options?.styles) {
    // Load records from an earlier release through the worker's normal cold start.
    await panel.evaluate(async (styles) => {
      await chrome.storage.local.remove('styleBackup')
      await chrome.storage.local.set({ styles })
    }, options.styles)
    const cdp = await ctx.newCDPSession(panel)
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    await cdp.detach()
    await panel.reload({ waitUntil: 'domcontentloaded' })
  }
  await panel.locator('#start').click()
  try {
    await panel.locator('.xterm-rows').filter({ hasText: 'RightHand-GitHub-CLI' }).waitFor()
  } catch (reason) {
    t.diagnostic('Test panel: ' + (await panel.locator('body').innerText()).slice(0, 500))
    throw reason
  }

  const host = join(home, '.local/righthand/host')
  const [socket, session] = (await readFile(join(home, 'bridge'), 'utf8')).trim().split('\n')
  const client = new Client({ name: 'browser-test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: join(host, 'node'),
    args: [join(host, 'mcp.js'), socket, session],
  }))
  t.after(() => client.close())
  const call = (name, args = {}) => client.callTool({ name, arguments: args })
  const style = async (name, args) => {
    const result = await call('style.' + name, args)
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  return { home, id, ctx, panel, call, style }
}

test('После установки из GitHub Chrome подключается к хосту и открывает вкладки через MCP', async (t) => {
  const { ctx, panel, call } = await openAgent(t)
  // The initial navigation from chrome.tabs.create can precede Playwright's request interception.
  const site = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.end(request.url === '/catalog' ? '<title>Catalog</title>' : '<title>Search</title>')
  }).listen(0, '127.0.0.1')
  await once(site, 'listening')
  t.after(() => site.close())
  const origin = 'http://127.0.0.1:' + site.address().port
  const page = await ctx.newPage()
  await page.goto(origin + '/catalog')
  await page.bringToFront()
  const [source] = await panel.evaluate(() => chrome.tabs.query({ active: true, lastFocusedWindow: true }))
  assert.equal(source.url, page.url())
  const urls = ['PLA', 'PETG', 'ABS'].map((q) => origin + '/search?q=' + q)
  const results = await Promise.all(urls.map((url) => call('open_tab', { url })))
  for (const result of results) assert.equal(result.content[0].text, 'OK')
  const opened = await t.waitFor(async () => {
    const tabs = await panel.evaluate((windowId) => chrome.tabs.query({ windowId }), source.windowId)
    const loaded = tabs.filter((tab) => tab.title === 'Search' && tab.status === 'complete')
    assert.deepEqual(loaded.map((tab) => tab.url).sort(), [...urls].sort())
    return loaded
  }, { timeout: 5000 })
  assert.ok(opened.every((tab) => !tab.active))
  assert.equal((await call('list_tabs')).isError, true)
  assert.equal((await call('switch_tab', { tabId: opened[0].id })).isError, true)
  assert.equal(JSON.parse((await call('read_page')).content[0].text).page, origin + '/catalog')

  await page.goto('about:blank')
  assert.equal((await call('read_page')).isError, true)
  assert.equal((await call('open_tab', { url: origin + '/catalog' })).content[0].text, 'OK')
  assert.equal(page.url(), 'about:blank')
})

test('Первое подключение, отказ для чужого ID и восстановление через команду панели', async (t) => {
  const { home, profile, ctx, id, panel } = await openExtension(t)
  await panel.getByText('Connect your computer').waitFor()
  assert.equal(await panel.locator('#agent').count(), 0)
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth), 340)
  await panel.locator('#retry').click()
  await panel.getByRole('status').filter({ hasText: 'Host not found' }).waitFor()
  const cdp = await ctx.newCDPSession(panel)
  await cdp.send('ServiceWorker.enable')
  await cdp.send('ServiceWorker.stopAllWorkers')
  await panel.locator('#settings:disabled').waitFor()
  assert.equal(await panel.getByText('Lost connection to the extension').count(), 0)
  assert.ok(await panel.locator('.install-command').isVisible())
  const manifests = join(profile, 'NativeMessagingHosts')
  await mkdir(manifests, { recursive: true })
  await writeFile(join(manifests, 'dev.righthand.host.json'), JSON.stringify({
    name: 'dev.righthand.host',
    description: 'Wrong ID',
    type: 'stdio',
    path: '/usr/bin/false',
    allowed_origins: ['chrome-extension://' + 'a'.repeat(32) + '/'],
  }))
  await panel.locator('#retry').click()
  await panel.getByText(/different copy of RightHand/).waitFor()
  await panel.getByRole('status').filter({ hasText: 'Access denied' }).waitFor()
  assert.match(await panel.locator('details').textContent(), /forbidden/)
  await panel.evaluate(() => {
    navigator.clipboard.writeText = async (value) => { window.copiedCommand = value }
  })
  await panel.getByRole('button', { name: 'Copy command' }).click()
  const command = await panel.evaluate(() => window.copiedCommand)
  const url = pathToFileURL(resolve('dist/install.sh')).href.replaceAll("'", '%27')
  assert.equal(command, "curl -fsSL --proto '=file' '" + url + "' | sh -s -- " + id)
  assert.equal(command, await panel.locator('code').textContent())
  const other = await ctx.newPage()
  await other.bringToFront()
  const beforeReload = '\x1b[?0uone\x1b[13;2utwo'
  const afterReload = beforeReload + '\x1b[13;9u\x1b[13;2u\r'
  await writeFile(
    join(home, 'codex'),
    [
      '#!/bin/sh',
      'stty raw -echo',
      'printf "\\033[?u\\033[>1u\\033[>3u\\033[?1049h\\033[>1u"',
      'printf "%220000s\\033[2J\\033[HRightHand-test-CLI\\r\\n" x',
      `dd bs=1 count=${afterReload.length} > "$HOME/keys" 2>/dev/null`,
      'printf "\\033[?1049l\\033[<u\\033[?u"',
      'cat >> "$HOME/keys"',
    ].join('\n') + '\n',
    { mode: 0o700 },
  )
  const shell = process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh'
  execFileSync(shell, ['-f', '-c', command], {
    cwd: home,
    env: { HOME: home, PATH: home + ':/usr/bin:/bin' },
    stdio: 'pipe',
  })
  await panel.bringToFront()
  await panel.locator('#start').click()
  const rows = panel.locator('.xterm-rows')
  await rows.filter({ hasText: 'RightHand-test-CLI' }).waitFor()
  await t.test('CLI сохраняет режим клавиатуры после длинного вывода и переподключения', async (t) => {
    const keys = () => readFile(join(home, 'keys'), 'utf8')
    await panel.locator('.xterm-helper-textarea').focus()
    await panel.keyboard.type('one')
    await panel.keyboard.press('Shift+Enter')
    await panel.keyboard.type('two')
    await t.waitFor(async () => assert.equal(await keys(), beforeReload))
    await t.waitFor(async () => {
      const length = await panel.evaluate(() => new Promise((resolve) => {
        const port = chrome.runtime.connect({ name: 'panel' })
        port.onMessage.addListener((message) => {
          if (message.type !== 'replay') return
          port.disconnect()
          resolve(message.data.length)
        })
      }))
      assert.ok(length < 200000)
    })
    await panel.reload({ waitUntil: 'domcontentloaded' })
    await rows.filter({ hasText: 'RightHand-test-CLI' }).waitFor()
    await panel.locator('.xterm-helper-textarea').focus()
    await panel.keyboard.press('Meta+Enter')
    await panel.keyboard.press('Shift+Enter')
    await panel.keyboard.press('Enter')
    // The CLI has returned to the normal screen and popped the nested mode.
    await t.waitFor(async () => assert.equal(await keys(), afterReload + '\x1b[?1u'))
  })
})

test('После переустановки и перезапуска расширения Resume открывает выбор или указанный диалог с новым MCP', async (t) => {
  let install
  const { home, panel, ctx } = await openExtension(t, async (home) => {
    for (const agent of ['codex', 'claude']) {
      await writeFile(join(home, agent), `#!/bin/sh
if [ "$1" = app-server ]; then
  IFS= read -r init
  printf '%s\\n' '{"id":0,"result":{}}'
  IFS= read -r ready
  IFS= read -r query
  printf '%s\\n' '{"id":1,"result":{"data":[]}}'
  exit 0
fi
printf '%s\\n' "$RIGHTHAND_SOCKET" "$RIGHTHAND_SESSION" "$PWD" "$@" > "$HOME/command"
echo Ready-to-resume
read value
`, { mode: 0o700 })
    }
    install = await githubInstaller(home)
    install()
    return join(home, '.local/righthand/extension')
  })
  const ready = panel.locator('.xterm-rows').filter({ hasText: 'Ready-to-resume' })
  const launch = async (id) => {
    await panel.locator(id).click()
    await ready.waitFor()
    return (await readFile(join(home, 'command'), 'utf8')).trim().split('\n')
  }
  const stop = async () => {
    await panel.locator('#stop').click()
    await panel.getByRole('dialog').getByRole('button', { name: 'End session' }).click()
    await panel.locator('#start').waitFor()
  }
  const select = async (name) => {
    await panel.locator('#agent').click()
    await panel.getByRole('option', { name, exact: true }).click()
  }
  const resume = panel.getByRole('radio', { name: 'Resume', exact: true })
  await select('Claude Code')
  const [, original, folder] = await launch('#start')
  assert.ok(folder.startsWith(join(home, '.local/righthand/workspace/')))
  await writeFile(join(folder, 'domains.txt'), 'example.org')
  const priorId = crypto.randomUUID()
  const priorFolder = join(home, '.local/righthand/workspace', crypto.randomUUID())
  const project = join(home, '.claude/projects', priorFolder.replace(/[^a-zA-Z0-9]/g, '-'))
  await mkdir(priorFolder)
  await mkdir(project, { recursive: true })
  await writeFile(join(project, priorId + '.jsonl'), JSON.stringify({
    type: 'user', sessionId: priorId, cwd: priorFolder, message: { role: 'user', content: 'Pick a domain for the workshop' },
  }))
  await t.waitFor(async () => {
    const saved = await panel.evaluate(() => chrome.storage.local.get('sessionFolders'))
    assert.deepEqual(saved.sessionFolders, { claude: folder })
  })
  const cdp = await ctx.newCDPSession(panel)
  await cdp.send('ServiceWorker.enable')
  await cdp.send('ServiceWorker.stopAllWorkers')
  await cdp.detach()
  install()
  await panel.reload({ waitUntil: 'domcontentloaded' })
  await panel.locator('#start').waitFor()
  await resume.click()
  await select('Claude Code')
  assert.equal(await panel.locator('#cwd').inputValue(), folder)
  const id = crypto.randomUUID()
  await panel.locator('#resume-id').fill(id)
  const [, next, cwd, ...args] = await launch('#resume')
  assert.equal(cwd, folder)
  assert.equal(await readFile(join(cwd, 'domains.txt'), 'utf8'), 'example.org')
  assert.notEqual(next, original)
  assert.deepEqual(args.slice(-2), ['--resume', id])
  await stop()
  await resume.click()
  const picker = panel.locator('#resume-id')
  await picker.click()
  await panel.getByRole('option').filter({ hasText: 'Pick a domain for the workshop' }).click()
  assert.equal(await picker.inputValue(), 'Pick a domain for the workshop')
  assert.equal(await panel.locator('#cwd').inputValue(), priorFolder)
  const [, resumed, selectedCwd, ...chosen] = await launch('#resume')
  assert.notEqual(resumed, original)
  assert.notEqual(resumed, priorId)
  assert.equal(selectedCwd, priorFolder)
  assert.deepEqual(chosen.slice(-2), ['--resume', priorId])
  await stop()
  await resume.click()
  await select('Codex')
  assert.equal(await panel.locator('#cwd').inputValue(), '')
  assert.equal(await panel.locator('#resume-id').inputValue(), '')
  await panel.getByRole('button', { name: 'Choose in terminal' }).waitFor()
  await panel.locator('#resume-id').fill('--last')
  await panel.locator('#resume').click()
  await panel.getByText(/Enter a valid session ID/).waitFor()
  await panel.locator('#resume-id').fill('')
  const [socket, session, , ...flags] = await launch('#resume')
  assert.deepEqual(flags.slice(-2), ['resume', '--all'])
  const stored = await panel.evaluate(() => chrome.storage.local.get(null))
  assert.deepEqual(stored.sessionFolders, { claude: folder })
  for (const secret of [original, next, session, id, priorId, priorFolder, 'Pick a domain', 'Ready-to-resume'])
    assert.ok(!JSON.stringify(stored).includes(secret))

  const client = new Client({ name: 'resume', version: '1' })
  const host = join(home, '.local/righthand/host')
  await client.connect(new StdioClientTransport({
    command: join(host, 'node'), args: [join(host, 'mcp.js'), socket, session],
  }))
  t.after(() => client.close())
  await ctx.route('https://rh.test/**', (route) => route.fulfill({
    contentType: 'text/html', body: '<title>Domains</title><p>Current page</p>',
  }))
  const page = await ctx.newPage()
  await page.goto('https://rh.test/domains')
  await panel.locator('#title').filter({ hasText: 'Domains' }).waitFor()
  const result = await client.callTool({ name: 'read_page', arguments: {} })
  assert.match(result.content[0].text, /Current page/)
  await stop()
  await panel.locator('#cwd').fill(home)
  await launch('#start')
  await stop()
  await resume.click()
  assert.equal(await panel.locator('#cwd').inputValue(), '')
  await panel.getByRole('button', { name: 'Last folder' }).click()
  assert.equal(await panel.locator('#cwd').inputValue(), home)
  await panel.getByRole('radio', { name: 'New session' }).click()
  assert.equal(await panel.locator('#cwd').inputValue(), home)
})

test('Список Resume — поиск, смена агента, запоздалый ответ, повтор и ввод ID', async (t) => {
  const { ctx, panel } = await openExtension(t)
  await panel.getByText('Connect your computer').waitFor()
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(() => {
    self.commands = []
    chrome.runtime.connectNative = () => ({
      onMessage: { addListener(fn) {
        self.emit = fn
        fn({ type: 'agents', agents: ['codex', 'claude', 'opencode'], styles: 'crud',
          resume: true, sessionList: true, styleBackup: true })
      } },
      disconnect() {},
      onDisconnect: { addListener() {} },
      postMessage(message) {
        if (message.type === 'styleBackup') self.emit({ type: 'styleBackup', id: message.id, status: 'done' })
        else self.commands.push(message)
      },
    })
  })
  await panel.locator('#retry').click()
  await panel.locator('#start').waitFor()
  const commands = () => worker.evaluate(() => self.commands)
  assert.deepEqual(await commands(), [])
  const picker = panel.locator('#resume-id')
  const select = async (label) => {
    await panel.locator('#agent').click()
    await panel.getByRole('option', { name: label, exact: true }).click()
  }
  const query = () => t.waitFor(async () => {
    const command = (await commands()).at(-1)
    assert.equal(command?.type, 'listSessions')
    return command
  })
  const answer = (request, sessions) => worker.evaluate(({ request, sessions }) => {
    self.emit({ ...request, type: 'sessions', ...(sessions ? { sessions } : { error: 'sessionListFailed' }) })
  }, { request, sessions })
  await panel.getByRole('radio', { name: 'Resume', exact: true }).click()
  const initial = await query()
  assert.equal(initial.agent, 'codex')
  await panel.locator('#resume-id[aria-busy=true]').waitFor()
  await select('Claude Code')
  const current = await query()
  assert.equal(current.agent, 'claude')
  assert.ok((await commands()).some(({ type, requestId }) => type === 'cancelSessionList' && requestId === initial.requestId))
  const old = { id: crypto.randomUUID(), title: 'Private old session', cwd: '/old', updated: 1700000000000 }
  await answer(initial, [old])
  await answer(current, [])
  await picker.click()
  await panel.getByText(/No saved RightHand sessions/).waitFor()
  assert.equal(await panel.getByText(old.title).count(), 0)
  await picker.press('Escape')
  await select('Codex')
  await answer(await query(), null)
  await panel.getByText(/Couldn’t load recent sessions/).waitFor()
  await picker.fill(old.id)
  assert.equal(await picker.inputValue(), old.id)
  await picker.fill('')
  await panel.getByRole('button', { name: 'Retry' }).click()
  const latest = await query()
  const recent = { id: crypto.randomUUID(), title: 'Choose a domain', cwd: '/example', updated: 1750000000000 }
  await picker.fill(recent.id)
  assert.equal(await panel.locator('#resume').isDisabled(), true)
  await answer(latest, [recent, old])
  await t.waitFor(async () => assert.equal(await panel.locator('#cwd').inputValue(), recent.cwd))
  assert.equal(await picker.inputValue(), recent.title)
  assert.equal(await panel.locator('#resume').isEnabled(), true)
  await picker.fill('')
  await select('Claude Code')
  const delayed = await query()
  await picker.fill(old.id)
  await panel.locator('#cwd').fill('/manual')
  await answer(delayed, [old])
  await t.waitFor(async () => assert.equal(await picker.inputValue(), old.title))
  assert.equal(await panel.locator('#cwd').inputValue(), '/manual')
  await select('Codex')
  await answer(await query(), [recent, old])
  await picker.fill('dOmAIn')
  await panel.getByRole('option').filter({ hasText: recent.title }).waitFor()
  assert.equal(await panel.locator('#resume-id-list').getByRole('option').count(), 1)
  await picker.press('ArrowDown')
  await picker.press('Enter')
  assert.equal(await picker.inputValue(), recent.title)
  assert.equal(await panel.locator('#cwd').inputValue(), recent.cwd)
  assert.equal((await commands()).at(-1).type, 'listSessions')
  await picker.fill('')
  assert.equal(await panel.locator('#cwd').inputValue(), '')
  await picker.fill(old.id.slice(0, 9))
  await panel.getByRole('option').filter({ hasText: old.title }).click()
  await panel.locator('#resume').click()
  await t.waitFor(async () => assert.deepEqual((await commands()).at(-1), {
    type: 'resume', agent: 'codex', cwd: old.cwd, id: old.id,
  }))
})

test('Старый хост не начинает новый диалог вместо Resume', async (t) => {
  const { ctx, panel } = await openExtension(t)
  await panel.getByText('Connect your computer').waitFor()
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(() => {
    self.commands = []
    chrome.runtime.connectNative = () => ({
      onMessage: { addListener(fn) {
        self.emit = fn
        self.hello = () => fn({ type: 'agents', agents: ['codex', 'opencode'], styles: 'crud', resume: self.updated })
        if (!self.delay) self.hello()
      } },
      disconnect() {},
      onDisconnect: { addListener() {} },
      postMessage(message) { self.commands.push(message) },
    })
  })
  await panel.locator('#retry').click()
  await panel.getByRole('radio', { name: 'Resume', exact: true }).click()
  await panel.getByText(/Update the local host to resume/).waitFor()
  await panel.getByText(/enter \/resume/).waitFor()
  assert.match(await panel.locator('code').innerText(), /install\.sh' \| sh -s -- --update$/)
  assert.equal(await panel.locator('#start, #resume').count(), 0)
  const check = panel.getByRole('button', { name: 'Check connection' })
  await check.click()
  await panel.getByText(/Update not detected/).waitFor()
  await worker.evaluate(() => { self.delay = true })
  await check.click()
  await panel.locator('.launch [aria-busy=true]').first().waitFor()
  await worker.evaluate(() => { self.updated = true; self.hello() })
  await panel.locator('#resume').waitFor()
  assert.deepEqual(await worker.evaluate(() => self.commands), [])
  await panel.locator('#resume').click()
  await t.waitFor(async () => assert.deepEqual(await worker.evaluate(() => self.commands), [
    { type: 'resume', agent: 'codex', cwd: '' },
  ]))
  await worker.evaluate(() => {
    self.emit({ type: 'startError', reason: 'directoryRequired' })
  })
  await panel.locator('#agent').click()
  await panel.getByRole('option', { name: 'OpenCode' }).click()
  assert.ok(await panel.locator('#resume').isDisabled())
  await panel.locator('#cwd').fill('/old')
  await panel.getByRole('button', { name: 'Resume latest session' }).click()
  await t.waitFor(async () => assert.deepEqual(await worker.evaluate(() => self.commands.at(-1)), {
    type: 'resume', agent: 'opencode', cwd: '/old',
  }))
  await worker.evaluate(() => self.emit({ type: 'startError', reason: 'openCodeNoSession' }))
  await panel.getByText(/No OpenCode sessions in this folder/).waitFor()
  assert.equal(await panel.locator('#cwd').inputValue(), '/old')
  await panel.locator('#resume-id').fill('ses_old')
  await panel.locator('#resume').click()
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => self.commands.at(-1).id), 'ses_old'))
  await worker.evaluate(() => {
    self.emit({ type: 'started', agent: 'opencode', cwd: '/old', resumed: true })
    self.emit({ type: 'exit', code: 1 })
  })
  await panel.getByText('Session ended with code 1').waitFor()
  assert.equal(await panel.locator('#resume-id').inputValue(), 'ses_old')
})

test('WebMCP от страницы не показывает недоступные инструменты или устаревшие ответы', async (t) => {
  const { ctx, panel } = await openExtension(t, undefined, { flags: ['--disable-blink-features=WebMCP,WebMCPTesting'] })
  await ctx.route('https://rh.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Catalog</title>' }),
  )
  await ctx.addInitScript(() => {
    const api = Object.assign(location.pathname === '/dynamic' ? new EventTarget() : {}, {
      async getTools() {
        if (location.pathname === '/dynamic') {
          window.reads = (window.reads ?? 0) + 1
          return window.dynamic ?? [{ name: 'live' }]
        }
        if (location.pathname === '/slow') return new Promise((resolve) => { window.complete = resolve })
        if (location.pathname === '/error') throw Error('Unavailable')
        if (location.pathname === '/malformed') {
          // A site can override the projection performed in its own JS world.
          return {
            map: () => [
              null, { name: {} }, { name: 'x'.repeat(201) }, { name: 'safe', description: {} },
              ...Array.from({ length: 100 }, (_, i) => ({ name: 'tool' + i, description: 'a'.repeat(500) })),
            ],
          }
        }
        return [
          { name: 'duplicate' }, { name: 'duplicate' }, { name: '' },
          { name: 'lookup', description: 'Find a product' },
        ]
      },
      executeTool() { throw Error('Unexpected tool call') },
    })
    if (location.pathname === '/readonly') delete api.executeTool
    Object.defineProperty(document, 'modelContext', {
      get() {
        window.checked = true
        return api
      },
    })
  })
  const slow = await ctx.newPage()
  await slow.goto('https://rh.test/slow')
  await slow.bringToFront()
  await slow.waitForFunction(() => !!window.complete, null, { timeout: 5000 })
  const current = await ctx.newPage()
  await current.goto('https://rh.test/catalog')
  await current.bringToFront()
  const badge = panel.getByRole('button', { name: 'WebMCP tools (1)' })
  await badge.click()
  await panel.getByText('Find a product').waitFor()
  await slow.evaluate(() => window.complete([{ name: 'outdated' }]))
  await current.evaluate(() => { document.title = 'Current catalog' })
  await panel.locator('#title').filter({ hasText: 'Current catalog' }).waitFor()
  await panel.getByText('Find a product').waitFor()
  assert.equal(await panel.getByText('outdated').count(), 0)
  await current.goto('https://rh.test/error')
  await current.waitForFunction(() => window.checked, null, { timeout: 5000 })
  await badge.waitFor({ state: 'hidden' })
  await panel.getByText('Find a product').waitFor({ state: 'hidden' })
  await current.goto('https://rh.test/readonly')
  await current.waitForFunction(() => window.checked, null, { timeout: 5000 })
  assert.equal(await panel.getByRole('button', { name: /WebMCP/ }).count(), 0)
  await current.goto('https://rh.test/malformed')
  await panel.getByRole('button', { name: 'WebMCP tools (101)' }).click()
  const tools = panel.getByRole('dialog')
  await tools.getByText('safe', { exact: true }).waitFor()
  await tools.getByText('+1', { exact: true }).waitFor()
  assert.equal(await tools.getByText('a'.repeat(300), { exact: true }).count(), 99)
  assert.equal(await tools.getByText('tool99', { exact: true }).count(), 0)
  await current.goto('https://rh.test/dynamic')
  await badge.click()
  await tools.getByText('live', { exact: true }).waitFor()
  await current.evaluate(() => {
    window.dynamic = [{ name: 'updated' }]
    document.modelContext.dispatchEvent(new Event('toolchange'))
  })
  await tools.getByText('updated', { exact: true }).waitFor()
  await current.evaluate(() => {
    window.dynamic = []
    document.modelContext.dispatchEvent(new Event('toolchange'))
  })
  await badge.waitFor({ state: 'hidden' })
  await slow.evaluate(() => { window.complete = undefined })
  await slow.bringToFront()
  await slow.waitForFunction(() => !!window.complete, null, { timeout: 5000 })
  await current.bringToFront()
  await current.waitForFunction(() => window.reads >= 4, null, { timeout: 5000 })
  assert.equal(await current.evaluate(() => {
    const before = window.reads
    document.modelContext.dispatchEvent(new Event('toolchange'))
    return window.reads - before
  }), 1)
})

for (const locale of ['ru-RU', 'en-US', 'de-DE']) {
  test('Панель, разрешения, навигация и возврат в терминал — ' + locale, async (t) => {
    const dir = resolve('dist/extension')
    const home = await mkdtemp(join(tmpdir(), 'righthand-locale-'))
    const ctx = await chromium.launchPersistentContext('', {
      env: { ...process.env, HOME: home },
      channel: 'chromium',
      locale,
      headless: true,
      executablePath: process.env.CHROMIUM_PATH,
      args: [
        '--disable-extensions-except=' + dir,
        '--load-extension=' + dir,
        '--enable-blink-features=WebMCP,WebMCPTesting',
      ],
    })
    t.after(async () => {
      await ctx.close()
      await rm(home, { recursive: true, force: true })
    })
    const worker =
      ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 5000 }))
    const id = worker.url().split('/')[2]
    const errors = []
    const panel = await ctx.newPage()
    panel.on('pageerror', (e) => errors.push(String(e)))
    const tab = await ctx.newPage()
    await ctx.route('https://rh.test/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: r.request().url().endsWith('/two')
          ? '<title>Details</title><p>error 42</p>'
          : '<title>Build</title><h1>Build log</h1><a id="open" href="/two">Open log</a>',
      }),
    )
    await tab.goto('https://rh.test/')
    await worker.evaluate(() => {
      let connections = 0
      chrome.runtime.connectNative = () => ({
        onMessage: {
          addListener(fn) {
            self.receive = fn
            connections++
            if (connections === 2) fn({ type: 'agents', agents: ['claude'] })
            if (connections === 3) fn({ type: 'agents', agents: ['claude', 'opencode'], styles: 'crud', styleBackup: true })
          },
        },
        disconnect() {},
        onDisconnect: { addListener(fn) { self.disconnectHost = fn } },
        postMessage(m) {
          if (m.type === 'styleBackup') self.receive({ type: 'styleBackup', id: m.id, status: 'done' })
          if (m.type === 'input') self.lastInput = m.data
          if (m.type === 'start') {
            self.receive({ type: 'started', agent: m.agent, cwd: '/test' })
            self.receive({ type: 'data', data: 'Hello' })
          }
          if (m.type === 'result') self.resolve(m.result)
        },
      })
    })
    await panel.goto('chrome-extension://' + id + '/panel.html', { waitUntil: 'domcontentloaded' })
    await tab.bringToFront()
    panel.setDefaultTimeout(6000)
    await panel.setViewportSize({ width: 340, height: 650 })
    const tool = (action, target, input, name) =>
      worker.evaluate(
        ([action, target, input, name]) =>
          new Promise((resolve) => {
            self.resolve = resolve
            self.receive({ type: 'tool', id: '1', request: { action, target, input, name } })
          }),
        [action, target, input, name],
      )
    const ru = locale === 'ru-RU'
    await panel.locator('#title').filter({ hasText: 'Build' }).waitFor()
    const toolbar = await panel.locator('.toolbar').boundingBox()
    const connecting = await panel.locator('.launch [role="status"]').boundingBox()
    assert.ok(Math.abs(connecting.x + connecting.width / 2 - 170) < 1)
    assert.ok(Math.abs(connecting.y + connecting.height / 2 - (650 + toolbar.height) / 2) < 1)
    await worker.evaluate(() => self.receive({ type: 'agents', agents: ['codex', 'claude', 'pi'] }))
    await panel.locator('#start').waitFor()
    assert.equal(await panel.locator('html').getAttribute('lang'), ru ? 'ru' : 'en')
    assert.equal(
      (await panel.locator('#start').innerText()).trim(),
      ru ? 'Запустить Codex' : 'Start Codex',
    )
    const form = await panel.locator('form').boundingBox()
    assert.ok(Math.abs(form.y - toolbar.height - (650 - form.y - form.height)) < 2)
    await panel.locator('.toolbar > svg').waitFor()
    for (const color of ['red', 'blue']) {
      const url = await tab.evaluate((color) => {
        const icon = document.querySelector('link[rel="icon"]') ?? document.createElement('link')
        icon.rel = 'icon'
        icon.href =
          'data:image/svg+xml,' +
          encodeURIComponent(
            `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="${color}"/></svg>`,
          )
        document.head.append(icon)
        return icon.href
      }, color)
      await panel.waitForFunction((url) => {
        const icon = document.querySelector('.toolbar > img')
        return icon?.src === url && icon.naturalWidth > 0
      }, url)
    }
    await panel.locator('#agent').click()
    assert.equal(await panel.getByRole('option').count(), 4)
    await panel
      .getByRole('option', { name: ru ? /OpenCode.*Не установлен/ : /OpenCode.*Not installed/ })
      .click()
    assert.match(await panel.locator('code').innerText(), /opencode/)
    assert.equal(await panel.locator('#start').count(), 0)
    await panel.evaluate(() => {
      navigator.clipboard.writeText = async (text) => {
        window.copiedCommand = text
      }
    })
    await panel.getByRole('button', { name: ru ? 'Копировать команду' : 'Copy command' }).click()
    assert.equal(
      await panel.evaluate(() => window.copiedCommand),
      await panel.locator('code').innerText(),
    )
    await panel.locator('#check-install').click()
    await panel.getByText(/opencode.*PATH/).waitFor()
    await panel.locator('#check-install').click()
    assert.match(await panel.locator('#start').innerText(), /OpenCode/)
    await panel.locator('#agent').click()
    await panel.getByRole('option', { name: 'Claude Code' }).click()
    await panel.locator('#cwd').fill('/test')
    await panel.locator('#start').click()
    await panel.locator('.xterm').waitFor()
    if (locale === 'en-US') {
      await t.test('Старый хост не может незаметно сохранить предпросмотр вместо запроса подтверждения', async () => {
        await worker.evaluate(() => {
          self.receive({ type: 'agents', agents: ['claude', 'opencode'], styles: true })
          self.connectMainHost = chrome.runtime.connectNative
          chrome.runtime.connectNative = () => ({
            onMessage: { addListener(fn) { fn({ type: 'agents', agents: ['claude'], styles: true }) } },
            onDisconnect: { addListener() {} }, disconnect() {},
          })
        })
        const { contextId } = JSON.parse((await tool('style.inspect')).text)
        const { previewId } = JSON.parse((await tool('style.preview', contextId, 'h1 {color:red}', 'Red')).text)
        await panel.getByRole('button', { name: 'Update host' }).waitFor()
        assert.match((await tool('style.save', previewId)).error, /Update the local host/)
        assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get({ styles: [] })).styles), [])
        await tool('style.discard', previewId)
        await panel.locator('.style-panel').waitFor({ state: 'hidden' })
        await worker.evaluate(() => {
          chrome.runtime.connectNative = self.connectMainHost
          self.receive({ type: 'agents', agents: ['claude', 'opencode'], styles: 'crud', styleBackup: true })
        })
      })
    }
    await t.test('Список WebMCP обновляется автоматически, действия выполняются только по запросу', async () => {
      const badge = panel.getByRole('button', { name: /WebMCP/ })
      assert.equal(await badge.count(), 0)
      const bounds = await panel.getByRole('main').boundingBox()
      await tab.evaluate(() => {
        window.calls = 0
        window.tools = new AbortController()
        for (const name of ['find', 'compare']) {
          document.modelContext.registerTool({
            name,
            description: 'Tool ' + name,
            inputSchema: name === 'find' ? { type: 'object', properties: { query: { type: 'string' } } } : undefined,
            execute(input) {
              window.calls++
              return { content: [{ type: 'text', text: input.query ?? 'compared' }] }
            },
          }, { signal: window.tools.signal })
        }
      })
      await badge.filter({ hasText: '2' }).waitFor()
      assert.deepEqual(await panel.getByRole('main').boundingBox(), bounds)
      await badge.click()
      const tools = panel.getByRole('dialog')
      await tools.getByText(ru ? 'Инструменты WebMCP' : 'WebMCP tools', { exact: true }).waitFor()
      await tools.getByText('Tool compare').waitFor()
      await tools.getByText('find', { exact: true }).waitFor()
      await panel.keyboard.press('Escape')
      await tools.waitFor({ state: 'hidden' })
      const blank = await ctx.newPage()
      await blank.bringToFront()
      await badge.waitFor({ state: 'hidden' })
      await tab.bringToFront()
      await badge.waitFor()
      await blank.close()
      assert.equal(await tab.evaluate(() => window.calls), 0)
      const available = JSON.parse((await tool('web_tools')).text)
      assert.equal(available.find((item) => item.name === 'find').inputSchema.properties.query.type, 'string')
      const call = tool('web_call', 'find', JSON.stringify({ query: 'PLA' }))
      await panel.locator('#allow').click()
      assert.equal(JSON.parse((await call).text).content[0].text, 'PLA')
      assert.equal(await tab.evaluate(() => window.calls), 1)
      const compare = tool('web_call', 'compare')
      await panel.locator('#request').filter({ hasText: 'compare' }).waitFor()
      await panel.locator('#allow').click()
      assert.equal(JSON.parse((await compare).text).content[0].text, 'compared')
      assert.equal(await tab.evaluate(() => window.calls), 2)
      await tab.evaluate(() => window.tools.abort())
      await badge.waitFor({ state: 'hidden' })
    })
    const picking = panel.getByText(
      ru ? 'Выберите элементы на странице' : 'Select elements on the page',
      { exact: true },
    )
    await panel.locator('#pick').click()
    await picking.waitFor()
    await panel.locator('.xterm-helper-textarea').focus()
    await panel.keyboard.press('Escape')
    await picking.waitFor({ state: 'hidden' })
    assert.equal(await worker.evaluate(() => self.lastInput), undefined)
    const attachments = panel.locator('.attachments')
    const terminal = panel.getByRole('main')
    await panel.locator('#pick').click()
    await picking.waitFor()
    const pickerBounds = await panel.locator('.selection').boundingBox()
    const terminalBounds = await terminal.boundingBox()
    await tab.locator('h1').click()
    await tab.locator('a').click()
    await tab.keyboard.press('Enter')
    await attachments.waitFor()
    assert.deepEqual(await attachments.boundingBox(), pickerBounds)
    assert.deepEqual(await terminal.boundingBox(), terminalBounds)
    assert.equal(tab.url(), 'https://rh.test/')
    assert.deepEqual(
      JSON.parse((await tool('selection')).text).map((item) => item.label),
      ['Build log', 'Open log'],
    )
    assert.doesNotMatch(await attachments.innerText(), /selector/)
    const tags = attachments.getByRole('button')
    assert.equal(await tags.count(), 2)
    assert.equal((await tags.first().boundingBox()).y, (await tags.last().boundingBox()).y)
    await panel.getByRole('button', { name: ru ? 'Убрать Build log' : 'Remove Build log' }).click()
    await panel.locator('#pick').click()
    await picking.waitFor()
    assert.equal(await attachments.count(), 0)
    assert.deepEqual(await terminal.boundingBox(), terminalBounds)
    await tab.locator('h1').click()
    await tab.keyboard.press('Escape')
    await picking.waitFor({ state: 'hidden' })
    assert.deepEqual(await terminal.boundingBox(), terminalBounds)
    assert.deepEqual(
      JSON.parse((await tool('selection')).text).map((item) => item.selector),
      ['#open'],
    )
    const before = await tool('read')
    for (const target of ['javascript:alert(1)', 'file:///tmp/file', 'https://user:pass@rh.test/']) {
      assert.ok((await tool('open_tab', target)).error)
    }
    const denied = await tool('tabs')
    const shot = await tool('screenshot')
    const notice = panel.locator('.notice')
    const closeNotice = notice.getByRole('button', { name: ru ? 'Закрыть' : 'Close' })
    await closeNotice.click()
    await notice.waitFor({ state: 'hidden' })
    await tool('screenshot')
    await notice.waitFor()
    await panel.locator('#settings').click()
    const switches = panel.getByRole('switch')
    assert.equal(await switches.count(), 5)
    assert.ok((await panel.locator('#done').boundingBox()).width < 100)
    assert.ok((await switches.first().boundingBox()).height <= 20)
    await worker.evaluate(() => {
      const set = chrome.storage.local.set.bind(chrome.storage.local)
      chrome.storage.local.set = async (data) => {
        chrome.storage.local.set = set
        await new Promise((resolve) => { self.finishSettings = resolve })
        return set(data)
      }
    })
    await panel
      .getByText(ru ? 'Снимки активной вкладки' : 'Screenshots of the active tab', { exact: true })
      .click()
    await tab.evaluate(() => { document.title = 'Saving settings' })
    await panel.locator('#title').filter({ hasText: 'Saving settings' }).waitFor()
    assert.ok(await panel.locator('#screenshots').isDisabled())
    await worker.evaluate(() => self.finishSettings())
    await panel.locator('#screenshots:checked').waitFor({ state: 'attached' })
    await tab.evaluate(() => { document.title = 'Build' })
    await panel.locator('#done').click()
    await notice.waitFor({ state: 'hidden' })
    await tab.bringToFront()
    const capture = await tool('screenshot')
    assert.match(capture.image, /^\/9j\//)
    const pendingClick = tool('click', '#open')
    const dialog = panel.getByRole('dialog', { name: ru ? 'Подтвердите действие' : 'Confirm action' })
    await dialog.waitFor()
    assert.equal(
      await panel.locator('#request').innerText(),
      ru ? 'Клик по элементу #open на rh.test?' : 'Click #open on rh.test?',
    )
    await panel.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect.getTiming().iterations !== Infinity)
          .map((a) => a.finished),
      ),
    )
    const bounds = await panel.locator('.modal-body').boundingBox()
    assert.ok(Math.abs(bounds.x + bounds.width / 2 - 170) < 1)
    assert.ok(Math.abs(bounds.y + bounds.height / 2 - 325) < 1)
    const other = await ctx.newPage()
    await other.goto('https://rh.test/two')
    await other.bringToFront()
    await panel.locator('#title').filter({ hasText: 'Details' }).waitFor()
    await panel.locator('.toolbar > svg').waitFor()
    assert.ok((await pendingClick).error)
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(JSON.parse((await tool('read')).text).text, 'error 42')
    const emptySelection = ru ? 'Ничего не выбрано' : 'Nothing selected'
    assert.equal((await tool('selection')).text, emptySelection)
    assert.equal(await attachments.count(), 0)
    assert.equal(tab.url(), 'https://rh.test/')
    await panel.locator('#pick').click()
    await picking.waitFor()
    await other.locator('p').click()
    await panel.locator('.selection').getByRole('button', { name: ru ? 'Готово' : 'Done' }).click()
    await attachments.filter({ hasText: 'error 42' }).waitFor()
    const selectedLabels = async () => JSON.parse((await tool('selection')).text).map((item) => item.label)
    await tab.bringToFront()
    await attachments.filter({ hasText: 'Open log' }).waitFor()
    assert.deepEqual(await selectedLabels(), ['Open log'])
    await other.bringToFront()
    await attachments.filter({ hasText: 'error 42' }).waitFor()
    assert.deepEqual(await selectedLabels(), ['error 42'])
    await tab.bringToFront()
    await attachments.filter({ hasText: 'Open log' }).waitFor()
    await other.goto(tab.url())
    await other.goto('https://rh.test/two')
    await other.bringToFront()
    assert.equal((await tool('selection')).text, emptySelection)
    await attachments.waitFor({ state: 'hidden' })
    await other.goto(tab.url())
    assert.equal((await tool('selection')).text, emptySelection)
    await other.close()
    await tab.bringToFront()
    await panel.locator('#title').filter({ hasText: 'Build' }).waitFor()
    await panel.locator('.toolbar > img').waitFor()
    await attachments.filter({ hasText: 'Open log' }).waitFor()
    assert.deepEqual(await selectedLabels(), ['Open log'])
    const cancelled = tool('click', '#open')
    await dialog.waitFor()
    await panel.locator('.xterm-helper-textarea').focus()
    await panel.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.ok((await cancelled).error)
    assert.equal(await worker.evaluate(() => self.lastInput), undefined)
    const click = tool('click', '#open')
    await panel.locator('#allow').click()
    const res = await click
    await tab.waitForURL('**/two', { timeout: 3000 })
    const after = await tool('read')
    assert.equal((await tool('selection')).text, emptySelection)
    await attachments.waitFor({ state: 'hidden' })
    await panel.reload({ waitUntil: 'domcontentloaded' })
    await panel.locator('.xterm').waitFor()
    assert.equal(JSON.parse(before.text).controls[0].selector, '#open')
    assert.ok(denied.error)
    assert.ok(shot.error)
    assert.equal(res.text, 'OK')
    assert.equal(JSON.parse(after.text).text, 'error 42')
    await panel.locator('#settings').click()
    const confirmations = panel.getByRole('group', {
      name: ru ? 'Запрашивать подтверждение' : 'Ask for confirmation',
    })
    await confirmations.waitFor()
    assert.equal(await confirmations.locator('input').count(), 2)
    assert.doesNotMatch(await panel.locator('.modal-body').innerText(), /RightHand \d+\./)
    await confirmations.getByText(ru ? 'Перед кликом' : 'Before clicking', { exact: true }).click()
    await panel.locator('#done').click()
    const pendingWebCall = tool('web_call', 'demo')
    await panel.locator('#deny').click()
    assert.ok((await pendingWebCall).error)
    assert.equal((await tool('click', 'p')).text, 'OK')
    await panel.locator('#settings').click()
    await confirmations.getByText(ru ? 'Перед кликом' : 'Before clicking', { exact: true }).click()
    await confirmations
      .getByText(ru ? 'Перед вызовом WebMCP' : 'Before calling WebMCP', { exact: true })
      .click()
    await panel.locator('#done').click()
    await tab.evaluate(() =>
      Object.defineProperty(document, 'modelContext', {
        value: {
          getTools: async () => [{ name: 'demo', inputSchema: { type: 'object' } }],
          executeTool: async (_, input) => ({ ok: input.query === 'PLA' }),
        },
      }),
    )
    assert.deepEqual(JSON.parse((await tool('web_call', 'demo', '{"query":"PLA"}')).text), { ok: true })
    const secondClick = tool('click', 'p')
    await panel.locator('#deny').click()
    assert.ok((await secondClick).error)
    const [tabId, approvedAt] = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
      const now = Date.now()
      Date.now = () => now
      return [tab.id, now]
    })
    const evaluate = tool('evaluate', 'document.title')
    await panel.locator('#request').filter({ hasText: 'https://rh.test' }).waitFor()
    await panel.locator('#allow').click()
    assert.equal(JSON.parse((await evaluate).text).result.value, 'Details')
    const deadline = () => worker.evaluate(async () => (await chrome.alarms.get('revoke')).scheduledTime)
    const expires = await deadline()
    assert.equal(expires, approvedAt + 15 * 60 * 1000)
    const attachedUrl = (id = tabId) => worker.evaluate(async (tabId) => {
      const result = await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression: 'location.href',
      })
      return result.result.value
    }, id)
    const waitForDetach = (id = tabId) => t.waitFor(() => assert.rejects(attachedUrl(id), /not attached/i))
    await worker.evaluate((time) => { Date.now = () => time }, expires - 60000)
    await tab.evaluate(() => {
      console.log('before navigation')
      history.pushState(null, '', '/items?sort=price#reviews')
      document.title = 'Items'
    })
    await panel.locator('#title').filter({ hasText: 'Items' }).waitFor()
    assert.equal(await attachedUrl(), tab.url())
    await tab.goto('https://rh.test/two')
    await panel.locator('#title').filter({ hasText: 'Details' }).waitFor()
    assert.equal(await attachedUrl(), tab.url())
    assert.equal(JSON.parse((await tool('evaluate', 'document.title')).text).result.value, 'Details')
    assert.match((await tool('console')).text, /before navigation/)
    assert.equal(await deadline(), expires)
    await worker.evaluate(async ({ expires, approvedAt }) => {
      Date.now = () => expires
      await chrome.alarms.create('revoke', { when: approvedAt })
    }, { expires, approvedAt })
    await waitForDetach()
    const second = tool('evaluate', 'document.title')
    await panel.locator('#allow').click()
    assert.equal(JSON.parse((await second).text).result.value, 'Details')
    await ctx.route('https://rh.test:8443/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Other port</title>' }),
    )
    await tab.goto('https://rh.test:8443/')
    await panel.locator('#title').filter({ hasText: 'Other port' }).waitFor()
    await waitForDetach()
    const differentOrigin = tool('evaluate', 'document.title')
    await panel.locator('#request').filter({ hasText: 'rh.test:8443' }).waitFor()
    await panel.locator('#deny').click()
    assert.ok((await differentOrigin).error)
    await dialog.waitFor({ state: 'hidden' })
    await tab.goto('https://rh.test/two')

    const duplicate = await ctx.newPage()
    await duplicate.goto(tab.url())
    await duplicate.evaluate(() => {
      document.title = 'Another log'
      document.querySelector('p').textContent = 'error 99'
    })
    const duplicateId = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
      return tab.id
    })
    const freshLogs = tool('console')
    await panel.locator('#allow').click()
    assert.doesNotMatch((await freshLogs).text, /before navigation/)
    await tab.bringToFront()
    await duplicate.bringToFront()
    await waitForDetach(duplicateId)
    for (const reason of ['exit', 'disconnect']) {
      for (const target of [tab, duplicate]) {
        await target.bringToFront()
        await panel.locator('#title').filter({ hasText: await target.title() }).waitFor()
        assert.equal((await tool('selection')).text, emptySelection)
        await panel.locator('#pick').click()
        await picking.waitFor()
        await target.locator('p').click()
        await target.keyboard.press('Enter')
        await attachments.waitFor()
        assert.deepEqual(await selectedLabels(), [await target.locator('p').innerText()])
      }
      const inspect = tool('evaluate', 'document.title')
      await panel.locator('#allow').click()
      assert.equal(JSON.parse((await inspect).text).result.value, 'Another log')
      await worker.evaluate((reason) => {
        if (reason === 'exit') self.receive({ type: 'exit', code: 0 })
        else self.disconnectHost()
      }, reason)
      await waitForDetach(duplicateId)
      await attachments.waitFor({ state: 'hidden' })
      await tab.bringToFront()
      await panel.locator('#title').filter({ hasText: 'Details' }).waitFor()
      assert.equal(await attachments.count(), 0)
      if (reason === 'exit') {
        await panel.locator('#start').waitFor()
        assert.equal(await notice.count(), 0)
        await panel.locator('#start').click()
        await panel.locator('.xterm').waitFor()
        await worker.evaluate(() => self.receive({ type: 'exit', code: 17 }))
        await notice.filter({ hasText: ru ? 'Сессия завершена. Код 17' : 'Session ended with code 17' }).waitFor()
        await closeNotice.click()
        await notice.waitFor({ state: 'hidden' })
        await panel.locator('#start').click()
        await panel.locator('.xterm').waitFor()
      }
    }
    assert.deepEqual(errors, [])
  })
}

test('После полного удаления RightHand темы восстанавливаются до открытия панели', async (t) => {
  const { home, id, ctx, panel, style } = await openAgent(t, { unpacked: true })
  const root = join(home, '.local/righthand')
  const backup = () => readFile(join(root, 'styles.json'), 'utf8').then(JSON.parse)
  await ctx.route('https://theme.test/**', (route) => route.fulfill({
    contentType: 'text/html', body: '<title>Shop</title><h1>Shop</h1>',
  }))
  const page = await ctx.newPage()
  await page.goto('https://theme.test/product?token=private')
  await panel.locator('#title').filter({ hasText: 'Shop' }).waitFor()
  const base = await style('create', {
    contextId: (await style('list')).contextId, name: 'Graphite', css: 'h1 {color:silver}',
  })
  const second = await style('create', {
    contextId: base.contextId, name: 'Larger', css: 'h1 {font-size:70px}', scope: 'page', enabled: false,
  })
  const { styles } = await panel.evaluate(() => chrome.storage.local.get('styles'))
  assert.deepEqual(await backup(), { version: 1, styles })
  await style('preview', { contextId: second.contextId, name: 'Draft', css: 'h1 {color:green}' })
  await panel.evaluate(() => chrome.storage.local.set({ screenshots: true, reinstallMarker: 'private' }))
  assert.doesNotMatch(JSON.stringify(await backup()), /private|Draft|screenshots|sessionFolders/)
  const cdp = await ctx.browser().newBrowserCDPSession()
  await cdp.send('Extensions.uninstall', { id })
  await page.goto('https://theme.test/product')
  const color = () => page.locator('h1').evaluate((heading) => getComputedStyle(heading).color)
  assert.equal(await color(), 'rgb(0, 0, 0)')
  assert.deepEqual(await cdp.send('Extensions.loadUnpacked', { path: join(root, 'extension') }), { id })
  await t.waitFor(async () => assert.equal(await color(), 'rgb(192, 192, 192)'), { timeout: 8000 })
  assert.notEqual(await page.locator('h1').evaluate((heading) => getComputedStyle(heading).fontSize), '70px')
  const reopened = await ctx.newPage()
  reopened.setDefaultTimeout(6000)
  await reopened.goto('chrome-extension://' + id + '/panel.html')
  await page.bringToFront()
  await reopened.locator('#title').filter({ hasText: 'Shop' }).waitFor()
  const storage = await reopened.evaluate(() => chrome.storage.local.get(null))
  assert.deepEqual(storage.styles, styles)
  for (const key of ['screenshots', 'sessionFolders', 'reinstallMarker']) assert.equal(storage[key], undefined)
  await reopened.locator('#styles').click()
  await reopened.getByText('Graphite', { exact: true }).waitFor()
  await reopened.getByText('Larger', { exact: true }).waitFor()

  // Loading an unpacked build from a different folder changes its ID and requires host registration.
  await cdp.send('Extensions.uninstall', { id })
  await page.reload()
  assert.equal(await color(), 'rgb(0, 0, 0)')
  const replacement = await cdp.send('Extensions.loadUnpacked', { path: resolve('dist/extension') })
  assert.notEqual(replacement.id, id)
  const setup = await ctx.newPage()
  setup.setDefaultTimeout(8000)
  await setup.goto('chrome-extension://' + replacement.id + '/panel.html')
  await setup.getByText(/different copy of RightHand/).waitFor()
  assert.deepEqual(await backup(), { version: 1, styles })
  const unexpected = []
  await ctx.route('https://theme.test/unexpected', (route) => {
    unexpected.push(route.request().url())
    return route.abort()
  })
  const modified = {
    ...styles[0], id: crypto.randomUUID(), name: 'External resource',
    css: 'h1 { background-image: url("https://theme.test/unexpected") !important; color: red !important; }',
  }
  await writeFile(join(root, 'styles.json'), JSON.stringify({ version: 1, styles: [modified, ...styles] }))
  execFileSync('/bin/sh', [resolve('dist/install.sh'), replacement.id], {
    cwd: home, env: { HOME: home, PATH: home + ':/usr/bin:/bin' }, stdio: 'pipe',
  })
  await setup.locator('#retry').click()
  await setup.locator('#start').waitFor()
  await t.waitFor(async () => assert.equal(await color(), 'rgb(192, 192, 192)'), { timeout: 8000 })
  assert.deepEqual(await setup.evaluate(async () => (await chrome.storage.local.get('styles')).styles.slice(1)), styles)
  assert.equal(await page.locator('h1').evaluate((node) => getComputedStyle(node).backgroundImage), 'none')
  assert.deepEqual(unexpected, [])
  await cdp.detach()
})

test('Сбой копирования сохраняет локальные изменения, повтор и удаление последней темы', async (t) => {
  const { home, ctx, panel, style } = await openAgent(t)
  const path = join(home, '.local/righthand/styles.json')
  await ctx.route('https://theme.test/**', (route) => route.fulfill({
    contentType: 'text/html', body: '<title>Backup</title><h1>Test</h1>',
  }))
  const page = await ctx.newPage()
  await page.goto('https://theme.test/')
  await panel.locator('#title').filter({ hasText: 'Backup' }).waitFor()
  await writeFile(path, 'broken')
  const entry = await style('create', {
    contextId: (await style('list')).contextId, name: 'Graphite', css: 'h1 {color:silver}',
  })
  await panel.locator('#styles').click()
  const warning = panel.getByText(/Couldn’t read or update the backup/)
  await warning.waitFor()
  assert.equal(await readFile(path, 'utf8'), 'broken')
  const local = () => panel.evaluate(() => chrome.storage.local.get(['styles', 'styleBackup']))
  const pending = await local()
  assert.deepEqual(pending.styleBackup.changed, { [entry.style.id]: 'all' })
  assert.equal(pending.styles[0].name, 'Graphite')
  await writeFile(path, JSON.stringify({ version: 1, styles: [] }))
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(() => {
    const set = chrome.storage.local.set.bind(chrome.storage.local)
    chrome.storage.local.set = async (data) => {
      if (data.styleBackup) {
        chrome.storage.local.set = set
        await new Promise((resolve) => { self.finishBackup = resolve })
      }
      return set(data)
    }
  })
  const retry = panel.getByRole('button', { name: 'Retry' })
  const size = await warning.boundingBox()
  await retry.click()
  await t.waitFor(async () => assert.ok(await worker.evaluate(() => !!self.finishBackup)))
  assert.ok(await retry.isDisabled())
  assert.deepEqual(await warning.boundingBox(), size)
  await worker.evaluate(() => self.finishBackup())
  const backedUp = async () => JSON.parse(await readFile(path, 'utf8')).styles
  await t.waitFor(async () => assert.deepEqual(await backedUp(), pending.styles))
  await warning.waitFor({ state: 'hidden' })
  await panel.locator('label[for="style-' + entry.style.id + '"]').click()
  await t.waitFor(async () => assert.equal((await backedUp())[0].enabled, false))
  const before = await readFile(path, 'utf8')
  await writeFile(path, 'broken')
  await panel.getByRole('button', { name: 'Delete style' }).click()
  await panel.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await warning.waitFor()
  assert.deepEqual((await local()).styles, [])
  await writeFile(path, before)
  const cdp = await ctx.newCDPSession(panel)
  await cdp.send('ServiceWorker.enable')
  await cdp.send('ServiceWorker.stopAllWorkers')
  await cdp.detach()
  await panel.reload({ waitUntil: 'domcontentloaded' })
  await t.waitFor(async () => assert.deepEqual(await backedUp(), []))
  assert.deepEqual((await local()).styles, [])
})

test('Стили сайта — перенос правила с главной на карточки в панели и по MCP', async (t) => {
  const origin = 'https://www.shop.test'
  const home = {
    id: crypto.randomUUID(), name: 'Graphite', css: 'body { color: silver !important; }',
    url: origin + '/', scope: 'page', enabled: true,
  }
  const section = {
    id: crypto.randomUUID(), name: 'Large text', css: 'h1 { font-size: 40px !important; }',
    url: origin + '/search/', scope: 'section', enabled: false,
  }
  const { home: profileHome, ctx, panel, style } = await openAgent(t, { styles: [home, section] })
  const backedUp = async () => JSON.parse(await readFile(join(profileHome, '.local/righthand/styles.json'), 'utf8')).styles
  await t.waitFor(async () => assert.deepEqual(await backedUp(), [home, section]))
  await ctx.route('https://*.test/**', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<title>Shop</title><h1>Shop</h1><a href="/catalog/123/detail.aspx">Product</a>',
  }))
  const page = await ctx.newPage()
  await page.goto(home.url)
  await page.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Shop' }).waitFor()
  const color = (tab, gray) => t.waitFor(async () => {
    assert.equal(await tab.evaluate(() => getComputedStyle(document.body).color),
      gray ? 'rgb(192, 192, 192)' : 'rgb(0, 0, 0)')
  }, { timeout: 5000 })
  const stored = () => panel.evaluate(async () => (await chrome.storage.local.get('styles')).styles)
  await color(page, true)
  await panel.locator('#styles').click()
  await panel.getByText('This page only').waitFor()
  await page.getByText('Product').click()
  await page.waitForURL('**/catalog/123/detail.aspx')
  await color(page, false)
  await panel.getByText('Graphite', { exact: true }).waitFor()
  await panel.getByText('Doesn’t apply to this page').nth(1).waitFor()
  assert.deepEqual(await stored(), [home, section])
  const apply = panel.getByRole('button', { name: 'Apply site-wide' }).last()
  await apply.click()
  await panel.getByText('All pages on www.shop.test').waitFor()
  await color(page, true)
  const site = { ...home, scope: 'site' }
  assert.deepEqual(await stored(), [site, section])
  await page.evaluate(() => history.pushState({}, '', '/catalog/456/detail.aspx?sku=2'))
  await color(page, true)
  await page.reload()
  await color(page, true)
  const { contextId } = await style('list')
  const changed = await style('update', { contextId, styleId: section.id, scope: 'site' })
  assert.equal(changed.style.matchesPage, true)
  assert.deepEqual(await stored(), [site, { ...section, url: home.url, scope: 'site' }])
  assert.deepEqual(await backedUp(), await stored())
  await apply.waitFor({ state: 'hidden' })
  const second = await ctx.newPage()
  await second.goto(origin + '/catalog/789/detail.aspx')
  await color(second, true)
  await second.goto('https://other.shop.test/catalog/789/detail.aspx')
  await color(second, false)
  await panel.locator('.style-panel').waitFor({ state: 'hidden' })
})

test('Проверка обновления хоста сохраняет текущий терминал и переключает следующую сессию', async (t) => {
  const { ctx, panel } = await openExtension(t)
  await panel.getByText('Connect your computer').waitFor()
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(() => {
    self.ports = []
    self.installed = true
    chrome.runtime.connectNative = () => {
      const state = { closed: false, messages: [] }
      self.ports.push(state)
      return {
        onMessage: {
          addListener(fn) {
            state.send = fn
            state.hello = () => fn({
              type: 'agents', agents: ['codex'], styles: self.installed === true ? true : 'crud',
              styleBackup: self.installed === 'updated',
            })
            if (!self.delay) state.hello()
          },
        },
        onDisconnect: { addListener(fn) { state.drop = fn } },
        disconnect() { state.closed = true },
        postMessage(input) {
          state.messages.push(input)
          if (input.type === 'styleBackup') state.send({ type: 'styleBackup', id: input.id, status: 'done' })
          if (input.type === 'start') {
            self.primary = state
            state.send({ type: 'started', agent: 'codex', cwd: '/test' })
          }
          if (input.type === 'stop') state.send({ type: 'exit', code: 17 })
        },
      }
    }
  })
  await panel.locator('#retry').click()
  await panel.locator('#start').click()
  await panel.locator('.xterm').waitFor()
  const terminal = await panel.locator('.xterm').elementHandle()
  await ctx.route('https://shop.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Shop</title>' }))
  const page = await ctx.newPage()
  await page.goto('https://shop.test/catalog/123')
  await page.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Shop' }).waitFor()
  await panel.locator('#styles').click()
  await panel.getByText('No styles saved for shop.test yet.').waitFor()
  assert.equal(await panel.locator('.style-panel code').count(), 0)
  await panel.getByRole('button', { name: 'Update host' }).click()
  const dialog = panel.getByRole('dialog')
  assert.match(await dialog.locator('code').innerText(), /install\.sh' \| sh -s -- --update$/)
  const check = dialog.getByRole('button', { name: 'Check connection' })
  await check.click()
  await dialog.getByText(/Update not detected yet/).waitFor()
  await worker.evaluate(() => { self.delay = true })
  await check.click()
  await dialog.locator('[aria-busy=true]').first().waitFor()
  await worker.evaluate(() => self.ports.at(-1).drop())
  await dialog.getByText(/Couldn’t check for the update/).waitFor()
  assert.ok(await terminal.evaluate((node) => node.isConnected))
  await worker.evaluate(() => {
    self.delay = false
    self.installed = 'updated'
  })
  await panel.evaluate(() => window.dispatchEvent(new Event('focus')))
  await dialog.getByText('Host updated', { exact: true }).waitFor()
  await dialog.getByText(/in your next session/).waitFor()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await worker.evaluate(() => self.primary.send({ type: 'data', data: 'Original process' }))
  await panel.locator('.xterm-rows').filter({ hasText: 'Original process' }).waitFor()
  assert.ok(await worker.evaluate(() => !self.primary.closed &&
    self.ports.filter((port) => port !== self.primary).every((port) => port.closed && !port.messages.length)))
  await panel.locator('#stop').click()
  await dialog.getByRole('button', { name: 'End session' }).click()
  await panel.getByText('Session ended with code 17').waitFor()
  await panel.locator('#start').click()
  await panel.locator('.xterm').waitFor()
  assert.ok(await worker.evaluate(() => self.ports.slice(0, -1).every((port) => port.closed) &&
    self.ports.at(-1).messages.some((input) => input.type === 'start')))
  assert.equal(await panel.getByRole('button', { name: 'Update host' }).count(), 0)

  // The user can close the popup before running the installer, leaving no panel to report success.
  await worker.evaluate(() => {
    self.installed = 'crud'
    self.primary.hello()
  })
  await panel.getByRole('button', { name: 'Update host' }).waitFor()
  await panel.locator('#styles').click()
  await panel.locator('.style-panel').waitFor({ state: 'hidden' })
  await worker.evaluate(() => {
    self.beforeUpdate = self.primary
    self.installed = 'updated'
    self.primary.send({ type: 'exit', code: 0 })
  })
  await panel.locator('#start').click()
  await panel.locator('.xterm').waitFor()
  assert.ok(await worker.evaluate(() => self.beforeUpdate.closed && self.primary !== self.beforeUpdate))
  await panel.locator('#styles').click()
  await panel.getByText('No styles saved for shop.test yet.').waitFor()
  assert.equal(await panel.getByRole('button', { name: 'Update host' }).count(), 0)
})

test('Стили через MCP — слияние старых стилей сайта без перехода на другую страницу', async (t) => {
  const origin = 'https://www.reg.ru'
  const base = {
    id: crypto.randomUUID(), name: 'Тёмный графит', url: origin + '/', scope: 'site', enabled: true,
    css: 'body { color: silver !important; }\nheader { color: gray !important; }',
  }
  const header = {
    id: crypto.randomUUID(), name: 'Тёмная шапка', url: origin + '/whois', scope: 'page', enabled: true,
    css: 'header { color: white !important; }',
  }
  const other = { ...base, id: crypto.randomUUID(), url: 'https://reg.ru/' }
  const styles = [base, header, other]
  const { home: profileHome, ctx, panel, call, style } = await openAgent(t, { styles })
  const backedUp = async () => JSON.parse(await readFile(join(profileHome, '.local/righthand/styles.json'), 'utf8')).styles
  await ctx.route(origin + '/**', (route) => route.fulfill({
    contentType: 'text/html', body: '<title>Domains</title><header>Title</header>',
  }))
  const whois = await ctx.newPage()
  await whois.goto(header.url)
  const home = await ctx.newPage()
  await home.goto(base.url)
  await home.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Domains' }).waitFor()
  const expectHeader = (page, color) => t.waitFor(async () => {
    assert.equal(await page.locator('header').evaluate((node) => getComputedStyle(node).color), color)
  }, { timeout: 5000 })
  const stored = () => panel.evaluate(async () => (await chrome.storage.local.get('styles')).styles)
  const white = 'rgb(255, 255, 255)'
  const gray = 'rgb(128, 128, 128)'
  await expectHeader(home, gray)
  await expectHeader(whois, white)
  assert.equal((await call('list_tabs')).isError, true)
  const { contextId, styles: listed } = await style('list')
  assert.deepEqual(listed.map((s) => [s.id, s.matchesPage]), [[base.id, true], [header.id, false]])
  assert.deepEqual((await style('inspect')).saved, listed)
  for (const entry of [base, header]) {
    const result = await style('get', { styleId: entry.id })
    assert.equal(result.style.css, entry.css)
    assert.equal(result.contextId, contextId)
  }
  assert.equal((await call('style.get', { styleId: other.id })).isError, true)
  assert.equal((await call('style.delete', { contextId, styleId: other.id })).isError, true)
  const merge = { contextId, name: 'Графит', styleIds: [header.id, base.id] }
  assert.equal((await call('style.merge', { ...merge, styleIds: [base.id, other.id] })).isError, true)
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(() => {
    const set = chrome.storage.local.set.bind(chrome.storage.local)
    chrome.storage.local.set = async (data) => {
      if (!data.styles) return set(data)
      chrome.storage.local.set = set
      throw Error('Merge storage full')
    }
  })
  const failed = await call('style.merge', merge)
  assert.equal(failed.isError, true)
  assert.match(failed.content[0].text, /Merge storage full/)
  assert.deepEqual(await stored(), styles)
  assert.deepEqual(await backedUp(), styles)
  await expectHeader(home, gray)
  await expectHeader(whois, white)
  const merged = await style('merge', merge)
  assert.equal(merged.status, 'saved')
  assert.notEqual(merged.contextId, contextId)
  assert.equal(merged.style.url, base.url)
  assert.equal(merged.style.scope, 'site')
  assert.equal(home.url(), base.url)
  assert.deepEqual((await style('list')).styles, [merged.style])
  const styleId = merged.style.id
  const css = base.css + '\n' + header.css
  assert.equal((await style('get', { styleId })).style.css, css)
  assert.deepEqual(await stored(), [{ ...base, id: styleId, name: merge.name, css }, other])
  assert.deepEqual(await backedUp(), await stored())
  await expectHeader(home, white)
  await expectHeader(whois, white)
  assert.equal((await call('style.get', { styleId: header.id })).isError, true)
  assert.equal((await call('style.delete', { contextId, styleId })).isError, true)
  // The next sync must remove the actual layer, even if a background edit failed halfway.
  await worker.evaluate(async (url) => {
    const [background] = await chrome.tabs.query({ url })
    const remove = chrome.scripting.removeCSS.bind(chrome.scripting)
    chrome.scripting.removeCSS = async (options) => {
      if (options.target.tabId !== background.id) return remove(options)
      chrome.scripting.removeCSS = remove
      self.missedEdit = true
      throw Error('Background renderer unavailable')
    }
  }, header.url)
  const edited = await style('update', { contextId: merged.contextId, styleId, css: 'header {color: navy}' })
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => self.missedEdit), true))
  await expectHeader(home, 'rgb(0, 0, 128)')
  await expectHeader(whois, white)
  await worker.evaluate((url) => {
    const get = chrome.tabs.get.bind(chrome.tabs)
    chrome.tabs.get = async (id) => {
      const tab = await get(id)
      if (tab.url === url) {
        chrome.tabs.get = get
        await new Promise((resolve) => { self.resumeTabRead = resolve })
      }
      return tab
    }
  }, header.url)
  const deleting = style('delete', { contextId: edited.contextId, styleId })
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => typeof self.resumeTabRead), 'function'))
  // The inactive page is still blocked. Reads and writes in the active one must finish independently.
  const deleted = await deleting
  assert.equal(deleted.status, 'deleted')
  assert.deepEqual(await stored(), [other])
  assert.deepEqual((await style('list')).styles, [])
  await expectHeader(home, 'rgb(0, 0, 0)')
  await expectHeader(whois, white)
  await whois.evaluate(() => { document.title = 'Whois' })
  await whois.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Whois' }).waitFor()
  await worker.evaluate(() => {
    const query = chrome.tabs.query.bind(chrome.tabs)
    chrome.tabs.query = async (options) => {
      const tabs = await query(options)
      if (options.active && options.lastFocusedWindow) {
        chrome.tabs.query = query
        self.listUrl = tabs[0].url
      }
      return tabs
    }
  })
  const blocked = call('style.list')
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => self.listUrl), header.url))
  await home.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Domains' }).waitFor()
  assert.deepEqual((await style('list')).styles, [])
  await whois.evaluate(() => history.pushState({}, '', '/offers'))
  await worker.evaluate(() => self.resumeTabRead())
  assert.equal((await blocked).isError, true)
  await expectHeader(whois, 'rgb(0, 0, 0)')
  assert.equal(await panel.getByRole('dialog').count(), 0)
})

test('Стиль страницы не переходит на соседний путь после сбоя удаления в фоновой вкладке', async (t) => {
  const { ctx, panel, style } = await openAgent(t)
  await ctx.route('https://shop.test/**', (route) => route.fulfill({
    contentType: 'text/html', body: '<title>Product</title><style>body{margin:0}</style>',
  }))
  const background = await ctx.newPage()
  await background.goto('https://shop.test/item')
  const page = await ctx.newPage()
  await page.goto('https://shop.test/item#description')
  await page.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Product' }).waitFor()
  const created = await style('create', {
    contextId: (await style('list')).contextId, name: 'Product', css: 'body {margin-top:20px}', scope: 'page',
  })
  await background.waitForFunction(() => getComputedStyle(document.body).marginTop === '20px')
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://shop.test/item', active: false })
    const remove = chrome.scripting.removeCSS.bind(chrome.scripting)
    chrome.scripting.removeCSS = async (options) => {
      if (options.target.tabId !== tab.id) return remove(options)
      chrome.scripting.removeCSS = remove
      self.missedRemoval = true
      throw Error('Background renderer unavailable')
    }
  })
  await style('delete', { contextId: created.contextId, styleId: created.style.id })
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => self.missedRemoval), true))
  assert.deepEqual((await style('list')).styles, [])
  await background.evaluate(() => history.pushState({}, '', '/cart'))
  await background.waitForFunction(() => getComputedStyle(document.body).marginTop === '0px', undefined, { timeout: 5000 })
})

test('Одна тема для сайта и явное ограничение текущим путём через MCP', async (t) => {
  const { ctx, panel, call, style } = await openAgent(t)
  await ctx.route('https://shop.test/**', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<title>Shop</title><style>body{margin:0}</style><main>Catalog</main>',
  }))
  const page = await ctx.newPage()
  await page.goto('https://shop.test/catalog?token=private#top')
  await page.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Shop' }).waitFor()
  const margin = (px) => page.waitForFunction(
    (px) => getComputedStyle(document.body).marginTop === px + 'px', px, { timeout: 5000 },
  )
  const path = (url) => page.evaluate((url) => history.pushState({}, '', url), url)
  const args = { name: 'Catalog', css: 'body {margin-top:20px}' }
  const preview = await style('preview', { ...args, contextId: (await style('inspect')).contextId, scope: 'page' })
  assert.equal(preview.scope, 'page')
  assert.equal(preview.url, 'https://shop.test/catalog')
  await margin(20)
  const save = panel.getByRole('button', { name: 'Save', exact: true })
  await panel.getByText('This page only', { exact: true }).waitFor()
  assert.equal(await save.getAttribute('title'), 'Save for this page only')
  const refined = await style('preview', { ...args, contextId: preview.contextId, css: 'body {margin-top:25px}' })
  assert.equal(refined.scope, 'page')
  await path('/catalog?sort=price#list')
  await margin(25)
  const { preview: sorted } = await style('inspect')
  assert.equal(sorted.scope, 'page')
  assert.equal(sorted.url, preview.url)
  await path('/catalog/item')
  await margin(0)
  await save.waitFor({ state: 'hidden' })
  assert.equal((await style('inspect')).preview, undefined)
  assert.equal((await call('style.save', { previewId: sorted.previewId })).isError, true)

  const draft = await style('preview', { ...args, contextId: (await style('inspect')).contextId })
  assert.equal(draft.scope, 'site')
  assert.equal(draft.url, 'https://shop.test/')
  await save.click()
  await panel.getByText('Saved', { exact: true }).waitFor()
  await page.goto('https://shop.test/catalog?token=private#top')
  await margin(20)
  const [theme] = (await style('list')).styles
  const { contextId, style: saved } = await style('get', { styleId: theme.id })
  const edited = await style('update', { contextId, styleId: theme.id, css: saved.css + '\nmain {padding:8px}' })
  assert.equal(edited.style.id, theme.id)
  assert.equal(edited.style.scope, 'site')
  assert.equal((await style('list')).styles.length, 1)

  const local = { ...args, name: 'Only catalog', css: 'body {margin-top:30px}' }
  await style('preview', { ...local, contextId: edited.contextId, scope: 'page' })
  await save.click()
  await panel.getByText('This page only', { exact: true }).waitFor()
  const both = await style('list')
  assert.deepEqual(both.styles.map(({ scope, url }) => [scope, url]), [
    ['site', 'https://shop.test/'], ['page', 'https://shop.test/catalog'],
  ])
  await page.reload()
  await margin(30)
  await path('/catalog/item')
  await margin(20)
  await panel.getByText('Doesn’t apply to this page', { exact: true }).waitFor()
  const other = await style('preview', { ...local, contextId: (await style('inspect')).contextId })
  const item = await style('save', { previewId: other.previewId, scope: 'page' })
  assert.equal(item.style.url, 'https://shop.test/catalog/item')
  const extra = await style('create', {
    contextId: item.contextId, name: 'Extra', css: 'main {padding:12px}', scope: 'page',
  })
  assert.equal(extra.style.scope, 'page')
  assert.equal(extra.style.url, item.style.url)
  const merged = await style('merge', {
    contextId: extra.contextId, styleIds: [item.style.id, extra.style.id], name: 'Product', scope: 'page',
  })
  assert.equal(merged.style.url, item.style.url)
  await path('/checkout')
  await margin(20)
  const list = await style('list')
  const renamed = await style('update', { contextId: list.contextId, styleId: merged.style.id, name: 'Product page' })
  assert.equal(renamed.style.url, item.style.url)
  assert.equal(renamed.style.matchesPage, false)
  const narrowed = await style('update', { contextId: renamed.contextId, styleId: theme.id, scope: 'page' })
  assert.equal(narrowed.style.url, 'https://shop.test/checkout')
  await path('/cart')
  await margin(0)
})

test('Стили через MCP — создание, редактирование и сохранение без подтверждения в панели', async (t) => {
  const { ctx, panel, call, style } = await openAgent(t)
  await ctx.route('https://rh.test/**', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<title>Catalog</title><style>body { margin: 0 }</style>' +
      (route.request().url().endsWith('/other') ? '<aside>Other page</aside>' : ''),
  }))
  const other = await ctx.newPage()
  await other.goto('https://rh.test/other')
  const page = await ctx.newPage()
  await page.goto('https://rh.test/current')
  await page.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Catalog' }).waitFor()
  await panel.locator('#styles').click()
  const margin = (page) => page.evaluate(() => getComputedStyle(document.body).marginTop)
  const expectOther = (top, visible) => t.waitFor(async () => {
    assert.equal(await margin(other), top)
    assert.equal(await other.locator('aside').isVisible(), visible)
  }, { timeout: 5000 })
  const { contextId } = await style('list')
  const create = { contextId, name: 'Base', css: 'body {margin-top: 40px}' }
  const first = await style('create', create)
  const styleId = first.style.id
  assert.equal(first.style.enabled, true)
  assert.equal(first.style.url, 'https://rh.test/')
  await panel.getByText('Base', { exact: true }).waitFor()
  assert.equal(await margin(page), '40px')
  await expectOther('40px', true)
  assert.equal((await call('style.create', { ...create, contextId: first.contextId })).isError, true)
  const update = { contextId: first.contextId, styleId }
  assert.equal((await call('style.update', update)).isError, true)
  assert.equal((await call('style.update', { ...update, css: 'body {background:url(https://other.test/x)}' })).isError, true)
  const edited = await style('update', { ...update, name: 'Hide links', css: 'aside {display: none}' })
  assert.equal(edited.style.id, styleId)
  assert.equal(edited.style.enabled, true)
  await panel.getByText('Hide links', { exact: true }).waitFor()
  assert.equal(await margin(page), '0px')
  await expectOther('0px', false)
  const disabled = await style('update', { contextId: edited.contextId, styleId, enabled: false })
  assert.equal(disabled.style.name, 'Hide links')
  await expectOther('0px', true)
  const draft = await style('preview', { ...create, contextId: disabled.contextId })
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(async () => {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
    const set = chrome.storage.local.set.bind(chrome.storage.local)
    chrome.storage.local.set = async (data) => {
      await set(data)
      if (!data.styles) return
      chrome.storage.local.set = set
      const remove = chrome.scripting.removeCSS.bind(chrome.scripting)
      chrome.scripting.removeCSS = async (options) => {
        if (options.target.tabId === active.id) throw Error('Cannot remove the draft after commit')
        return remove(options)
      }
      self.restoreRemoval = () => { chrome.scripting.removeCSS = remove }
    }
  })
  const saved = await style('save', { previewId: draft.previewId })
  await worker.evaluate(() => self.restoreRemoval())
  assert.equal(saved.status, 'saved')
  assert.equal((await style('inspect')).preview, undefined)
  await expectOther('40px', true)
  assert.equal((await call('style.save', { previewId: draft.previewId })).isError, true)
  const hidden = await style('update', { contextId: saved.contextId, styleId: saved.style.id, enabled: false })
  assert.equal(await margin(page), '0px')
  const restored = await style('update', { contextId: hidden.contextId, styleId: saved.style.id, enabled: true })
  const args = { contextId: restored.contextId, styleIds: [saved.style.id, styleId], name: 'Combined' }
  assert.equal((await call('style.merge', args)).isError, true)
  assert.deepEqual((await style('list')).styles, [disabled.style, saved.style])
  const combined = await style('merge', { ...args, enabled: true })
  await panel.getByText('Combined', { exact: true }).waitFor()
  await expectOther('40px', false)
  await page.reload()
  assert.equal((await call('style.delete', { contextId: combined.contextId, styleId: combined.style.id })).isError, true)
  const fresh = await style('list')
  assert.deepEqual(fresh.styles, [combined.style])
  await style('delete', { contextId: fresh.contextId, styleId: combined.style.id })
  await expectOther('0px', true)
  assert.deepEqual((await style('list')).styles, [])
  await t.test('CSS большой объединённой темы можно прочитать и отредактировать', async () => {
    const rules = (prefix) => Array.from({ length: 250 }, (_, i) => '.' + prefix + i + ' {color:red}').join('\n')
    const one = await style('create', { contextId: (await style('list')).contextId, name: 'A', css: rules('a') })
    const two = await style('create', { contextId: one.contextId, name: 'B', css: rules('b') })
    const merged = await style('merge', {
      contextId: two.contextId, name: 'C', styleIds: [one.style.id, two.style.id],
    })
    const styleId = merged.style.id
    const { contextId, style: large } = await style('get', { styleId })
    assert.equal(large.css.split('\n').length, 500)
    await style('update', { contextId, styleId, css: large.css + '\nbody {margin-top: 20px}' })
    assert.equal(await margin(page), '20px')
  })
})

test('Стили через MCP — черновик следует за страницами сайта в своей вкладке', async (t) => {
  const { ctx, panel, call, style } = await openAgent(t)
  const [worker] = ctx.serviceWorkers()
  await ctx.route('https://*.test/**', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<title>Shop</title><style>body{background:white!important}</style><h1>Shop</h1>',
  }))
  const site = 'https://shop.test'
  const page = await ctx.newPage()
  await page.goto(site + '/catalog/new')
  await page.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Shop' }).waitFor()
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const radio = (name) => panel.getByRole('radio', { name, exact: true })
  const expectTheme = async (after) => {
    await page.waitForFunction((dark) => getComputedStyle(document.body).backgroundColor ===
      (dark ? 'rgb(20, 20, 20)' : 'rgb(255, 255, 255)'), after, { timeout: 5000 })
    await t.waitFor(async () => assert.equal(await radio(after ? 'After' : 'Before').isChecked(), true))
  }
  const css = 'body {background: rgb(20, 20, 20)}'
  const { contextId } = await style('inspect')
  assert.equal((await call('screenshot')).isError, true)
  await panel.locator('.notice').waitFor()
  const first = await style('preview', { contextId, name: 'Dark', css })
  await panel.locator('.notice').waitFor({ state: 'hidden' })
  await expectTheme(true)
  assert.equal(await panel.locator('.style-panel').getByRole('combobox').count(), 0)
  assert.equal(await button('Save').getAttribute('title'), 'Save for all pages on shop.test')
  await worker.evaluate(() => {
    const insert = chrome.scripting.insertCSS.bind(chrome.scripting)
    chrome.scripting.insertCSS = async () => {
      chrome.scripting.insertCSS = insert
      self.rejectedEarlyStyle = true
      throw Error('Document not ready')
    }
  })
  await page.goto(site + '/product/123')
  await expectTheme(true)
  assert.equal(await worker.evaluate(() => self.rejectedEarlyStyle), true)
  assert.equal(await button('Save').getAttribute('title'), 'Save for all pages on shop.test')
  assert.equal((await call('style.preview', { contextId: first.contextId, name: 'Stale', css })).isError, true)
  assert.equal((await call('style.discard', { previewId: first.previewId })).isError, true)
  await radio('Before').click()
  await expectTheme(false)
  await page.reload()
  await expectTheme(false)
  await page.evaluate(() => history.pushState({}, '', '/offers?sort=price#list'))
  await expectTheme(false)
  await radio('After').click()
  await expectTheme(true)
  await page.evaluate(() => history.replaceState({}, '', '/offers?sort=rating'))
  await page.goBack()
  await expectTheme(true)
  await page.goBack()
  await expectTheme(true)
  const current = await style('inspect')
  assert.equal(current.preview.name, 'Dark')
  assert.ok(current.preview.visible)
  assert.equal(current.elements[0].computed['background-color'], 'rgb(20, 20, 20)')
  assert.equal(await button('Save').getAttribute('title'), 'Save for all pages on shop.test')
  await worker.evaluate(() => {
    const remove = chrome.scripting.removeCSS.bind(chrome.scripting)
    chrome.scripting.removeCSS = async (options) => {
      chrome.scripting.removeCSS = remove
      await new Promise((resolve) => { self.resumeRemoval = resolve })
      return remove(options)
    }
  })
  const replacing = call('style.preview', {
    contextId: current.contextId, name: 'Wrong page', css: 'body {background:blue}',
  })
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => typeof self.resumeRemoval), 'function'))
  await page.evaluate(() => {
    history.pushState({}, '', '/cart')
    document.title = 'Cart'
  })
  await panel.locator('#title').filter({ hasText: 'Cart' }).waitFor()
  await worker.evaluate(() => self.resumeRemoval())
  assert.equal((await replacing).isError, true)
  await expectTheme(true)
  assert.equal((await style('inspect')).preview.name, 'Dark')
  assert.deepEqual(await panel.evaluate(async () => (await chrome.storage.local.get({ styles: [] })).styles), [])
  await page.goto('https://other.test/')
  await radio('After').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(255, 255, 255)')
  assert.equal((await style('inspect')).preview, undefined)
})

test('Стили через MCP — «Назад» не возвращает отменённую тему из кеша страницы', async (t) => {
  const { ctx, panel, call } = await openAgent(t, { ignoreDefaultArgs: ['--disable-back-forward-cache'] })
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end('<title>' + request.url + '</title><a href="/detail">Link</a>')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const page = await ctx.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port + '/catalog')
  await page.bringToFront()
  const { contextId } = JSON.parse((await call('style.inspect')).content[0].text)
  const preview = await call('style.preview', { contextId, name: 'Red', css: 'body {color:red}' })
  assert.ok(!preview.isError)
  const expectColor = (red) => page.waitForFunction((red) => getComputedStyle(document.body).color ===
    (red ? 'rgb(255, 0, 0)' : 'rgb(0, 0, 0)'), red, { timeout: 5000 })
  await expectColor(true)
  await page.locator('a').click()
  await expectColor(true)
  await panel.getByRole('button', { name: 'Cancel preview' }).click()
  await expectColor(false)
  await page.evaluate(() => history.back())
  await page.waitForFunction(() => location.pathname === '/catalog')
  await expectColor(false)
  assert.equal(JSON.parse((await call('style.inspect')).content[0].text).preview, undefined)
})

test('Стили через MCP — экспорт сохранённой темы в Stylus без активного агента', async (t) => {
  const { ctx, panel, call } = await openAgent(t)
  await ctx.route('https://rh.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Shop</title><h1>Shop</h1>' }))
  const page = await ctx.newPage()
  await page.goto('https://rh.test/products')
  await page.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Shop' }).waitFor()
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const stored = () => panel.evaluate(async () => (await chrome.storage.local.get('styles')).styles)
  const { contextId } = JSON.parse((await call('style.inspect')).content[0].text)
  const preview = await call('style.preview', { contextId, name: 'Dark', css: 'h1 {color:green}' })
  assert.ok(!preview.isError, preview.content[0].text)
  await button('Save').click()
  await panel.getByText('Saved', { exact: true }).waitFor()
  const saved = await stored()
  await panel.locator('#stop').click()
  await panel.getByRole('dialog').getByRole('button', { name: 'End session' }).click()
  await panel.locator('#start').waitFor()
  await button('CSS and export').click()
  const open = button('Open in Stylus')
  await panel.getByText(/turn this style off in RightHand/).waitFor()
  assert.equal(await panel.getByText(/preview will close/).count(), 0)
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs)
    chrome.tabs.create = () => new Promise((_, reject) => {
      chrome.tabs.create = create
      self.failExport = () => reject(Error('Test tab creation failed'))
    })
  })
  await open.click()
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => typeof self.failExport), 'function'))
  assert.ok(await open.isDisabled())
  await worker.evaluate(() => self.failExport())
  await panel.getByText('Test tab creation failed').waitFor()
  assert.deepEqual(await stored(), saved)
  const [installer] = await Promise.all([ctx.waitForEvent('page', { timeout: 6000 }), open.click()])
  await installer.waitForURL(/\/RightHand\.user\.css$/, { timeout: 6000 })
  const css = await installer.locator('body').textContent()
  assert.match(css, /@name\s+Dark/)
  assert.ok(css.includes('url-prefix("https://rh.test/")'))
  assert.ok(css.includes(saved[0].css))
  await installer.close()
  await page.bringToFront()
  assert.deepEqual(await stored(), saved)
  assert.equal(await page.locator('h1').evaluate((node) => getComputedStyle(node).color), 'rgb(0, 128, 0)')
})

test('Стили через MCP — предпросмотр в одной вкладке, сохранение для всего сайта и отмена', async (t) => {
  const { ctx, panel, call, style: tool } = await openAgent(t)
  const errors = []
  panel.on('pageerror', (error) => errors.push(error.message))
  await ctx.route('https://*.test/**', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<title>Style test</title><style>h1 {color:black!important}</style><h1>Title</h1><aside>Links</aside>',
  }))
  const current = await ctx.newPage()
  const url = 'https://rh.test/docs/test?private=1#title'
  const color = (tab) => tab.locator('h1').evaluate((node) => getComputedStyle(node).color)
  const expectColor = (tab, value) => t.waitFor(async () => assert.equal(await color(tab), value), { timeout: 5000 })
  const original = 'rgb(0, 0, 0)'
  const red = 'rgb(255, 0, 0)'
  const green = 'rgb(0, 128, 0)'
  await current.goto(url)
  await current.bringToFront()
  await panel.locator('#title').filter({ hasText: 'Style test' }).waitFor()
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const radio = (name) => panel.getByRole('radio', { name, exact: true })
  await button('Site styles').click()
  await panel.getByText(/Tell the agent/).waitFor()
  await button('Site styles').click()
  const terminal = await panel.locator('.xterm').elementHandle()
  await panel.locator('#pick').click()
  await panel.locator('.selection').waitFor()
  await current.locator('h1').click()
  await current.keyboard.press('Enter')
  await panel.locator('.attachments').waitFor()
  const inspected = await tool('inspect')
  assert.equal(inspected.elements[0].tag, 'h1')
  assert.equal(inspected.elements[0].computed.color, original)
  const name = 'Reading view'
  const css = 'h1 {color: red; font-size: 24px} aside {display:none}'
  const preview = (contextId, css) => tool('preview', { contextId, name, css })
  const first = await preview(inspected.contextId, css)
  assert.deepEqual(first.matchesPerRule, [1, 1])
  await expectColor(current, red)
  assert.equal(await current.locator('aside').isVisible(), false)
  assert.equal((await call('style.preview', { contextId: inspected.contextId, name, css })).isError, true)
  await radio('Before').click()
  await expectColor(current, original)
  assert.equal(await current.locator('aside').isVisible(), true)
  await radio('After').click()
  await expectColor(current, red)
  assert.ok(await terminal.evaluate((node) => node.isConnected))
  assert.ok(await panel.locator('.xterm-helper-textarea').evaluate((node) => node === document.activeElement))
  for (const bad of [
    'h1 {background: url(https://other.test/x.png)}', 'h1 {background: image-set("x" 1x)}',
    '@import "other.css"; h1 {color:red}', 'h1 { color:var(--x); }',
    'h1 {content:"fake"}', '.missing {color:green}', 'h1 { --x: url(x); }',
  ]) {
    const result = await call('style.preview', { contextId: first.contextId, name, css: bad })
    assert.equal(result.isError, true, bad)
  }
  await expectColor(current, red)
  const next = await preview(first.contextId, 'h1 {color:green}')
  await expectColor(current, green)
  assert.equal(await current.locator('aside').isVisible(), true)
  assert.equal((await call('style.discard', { previewId: first.previewId })).isError, true)
  const stored = () => panel.evaluate(async () => (await chrome.storage.local.get({ styles: [] })).styles)
  assert.deepEqual(await stored(), [])
  await button('Site styles').click()
  await radio('After').waitFor({ state: 'hidden' })
  await button('Site styles').click()
  await radio('After').waitFor()
  await button('CSS and export').click()
  await panel.getByText('Open in Stylus', { exact: true }).waitFor()
  await panel.getByText('https://rh.test/', { exact: true }).waitFor()
  const [download] = await Promise.all([panel.waitForEvent('download'), button('.user.css').click()])
  const exported = await readFile(await download.path(), 'utf8')
  assert.ok(exported.includes('url-prefix("https://rh.test/")'))
  assert.ok(!exported.includes('/docs/test'))
  assert.match(await panel.locator('pre').textContent(), /green/)
  await button('CSS and export').click()
  const second = await ctx.newPage()
  await second.goto('https://rh.test/catalog/other?sort=new')
  await second.bringToFront()
  await radio('After').waitFor({ state: 'hidden' })
  assert.equal(await color(second), original)
  assert.equal((await call('style.save', { previewId: next.previewId })).isError, true)
  await current.bringToFront()
  const [worker] = ctx.serviceWorkers()
  await worker.evaluate(() => {
    const set = chrome.storage.local.set.bind(chrome.storage.local)
    chrome.storage.local.set = (data) => {
      if (!data.styles) return set(data)
      chrome.storage.local.set = set
      return new Promise((_, reject) => {
        self.failSave = () => reject(Error('Test storage full'))
      })
    }
  })
  await button('Save').click()
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => typeof self.failSave), 'function'), { timeout: 5000 })
  assert.ok(await button('Save').isDisabled())
  await worker.evaluate(() => self.failSave())
  await panel.getByText('Test storage full').waitFor()
  assert.deepEqual(await stored(), [])
  await expectColor(second, original)
  await expectColor(current, green)
  await second.bringToFront()
  const otherDraft = await preview((await tool('inspect')).contextId, css)
  await expectColor(second, red)
  await current.bringToFront()
  await panel.getByRole('radio', { name: 'After' }).waitFor()
  await button('Save').click()
  await panel.getByText('Saved', { exact: true }).waitFor()
  const [saved] = await stored()
  assert.equal(saved.scope, 'site')
  assert.equal(saved.url, 'https://rh.test/')
  assert.ok(!JSON.stringify(saved).includes('private'))
  await expectColor(second, red)
  await second.bringToFront()
  await tool('discard', { previewId: otherDraft.previewId })
  await expectColor(second, green)
  await current.bringToFront()
  await current.reload()
  await expectColor(current, green)
  await current.evaluate(() => history.pushState({}, '', '/catalog/test2'))
  await expectColor(current, green)
  await current.evaluate(() => history.back())
  await expectColor(current, green)
  await second.goto('https://other.test/docs/test')
  assert.equal(await color(second), original)
  await current.bringToFront()
  await panel.getByText('All pages on rh.test', { exact: true }).waitFor()
  const toggle = panel.getByText(name, { exact: true })
  await toggle.click()
  await expectColor(current, original)
  await toggle.click()
  await expectColor(current, green)
  const deleteDialog = panel.getByRole('dialog', { name: 'Delete style?' })
  const confirm = deleteDialog.getByRole('button', { name: 'Delete', exact: true })
  const cancel = deleteDialog.getByRole('button', { name: 'Cancel', exact: true })
  const row = panel.locator('.style-panel')
  const height = await row.evaluate((node) => node.clientHeight)
  await button('Delete style').click()
  await deleteDialog.getByText(name, { exact: true }).waitFor()
  await deleteDialog.getByText(saved.url, { exact: true }).waitFor()
  assert.equal(await row.evaluate((node) => node.clientHeight), height)
  await t.waitFor(async () => assert.ok(await cancel.evaluate((node) => node === document.activeElement)))
  await panel.keyboard.press('Escape')
  await deleteDialog.waitFor({ state: 'hidden' })
  await button('Delete style').click()
  await cancel.click()
  await deleteDialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await stored(), [saved])
  await expectColor(current, green)
  await button('Delete style').click()
  await worker.evaluate(() => {
    const set = chrome.storage.local.set.bind(chrome.storage.local)
    chrome.storage.local.set = (data) => {
      if (!data.styles) return set(data)
      chrome.storage.local.set = set
      return new Promise((_, reject) => {
        self.failDelete = () => reject(Error('Test delete failed'))
      })
    }
  })
  await confirm.click()
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => typeof self.failDelete), 'function'))
  assert.ok(await cancel.isDisabled())
  await panel.keyboard.press('Escape')
  await worker.evaluate(() => self.failDelete())
  await deleteDialog.getByRole('alert').filter({ hasText: 'Test delete failed' }).waitFor()
  await expectColor(current, green)
  assert.deepEqual(await stored(), [saved])
  await confirm.click()
  await deleteDialog.waitFor({ state: 'hidden' })
  await expectColor(current, original)
  assert.deepEqual(await stored(), [])
  const stale = await preview((await tool('inspect')).contextId, css)
  await current.reload()
  await expectColor(current, red)
  await radio('After').waitFor()
  const restored = await tool('inspect')
  assert.notEqual(restored.contextId, stale.contextId)
  assert.notEqual(restored.preview.previewId, stale.previewId)
  assert.equal((await call('style.save', { previewId: stale.previewId })).isError, true)
  await tool('discard', { previewId: restored.preview.previewId })
  await expectColor(current, original)
  const discard = await preview((await tool('inspect')).contextId, css)
  await tool('discard', { previewId: discard.previewId })
  await expectColor(current, original)
  await preview((await tool('inspect')).contextId, css)
  await button('Cancel preview').click()
  await expectColor(current, original)
  await preview((await tool('inspect')).contextId, css)
  await button('Save').click()
  await panel.getByText('Saved', { exact: true }).waitFor()
  assert.equal((await stored())[0].url, 'https://rh.test/')
  const live = await preview((await tool('inspect')).contextId, 'h1 {color:green}')
  await expectColor(current, green)
  await worker.evaluate(() => {
    const remove = chrome.scripting.removeCSS.bind(chrome.scripting)
    chrome.scripting.removeCSS = async (target) => {
      chrome.scripting.removeCSS = remove
      await new Promise((resolve) => { self.resumeRemoval = resolve })
      return remove(target)
    }
  })
  const replacing = call('style.preview', { contextId: live.contextId, name, css: 'h1 {color:blue}' })
  await t.waitFor(async () => assert.equal(await worker.evaluate(() => typeof self.resumeRemoval), 'function'))
  await panel.close()
  await worker.evaluate(() => self.resumeRemoval())
  assert.equal((await replacing).isError, true)
  await expectColor(current, red)
  await current.goto('https://rh.test/docs/new')
  await expectColor(current, red)
  await current.goto('https://rh.test/other')
  await expectColor(current, red)
  await current.goto('https://sub.rh.test/other')
  assert.equal(await color(current), original)
  assert.deepEqual(errors, [])
})
