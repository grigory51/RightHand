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

async function openExtension(t, install, flags = []) {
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
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir, ...flags],
  })
  const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const id = new URL(worker.url()).hostname
  const panel = await ctx.newPage()
  panel.setDefaultTimeout(6000)
  await panel.setViewportSize({ width: 340, height: 620 })
  await panel.goto('chrome-extension://' + id + '/panel.html', { waitUntil: 'domcontentloaded' })
  return { home, profile, ctx, id, panel }
}

test('После установки из GitHub Chrome подключается к хосту и открывает вкладки через MCP', async (t) => {
  const { home, profile, ctx, id, panel } = await openExtension(t, async (home) => {
    await writeFile(join(home, 'codex'), `#!/bin/sh
printf '%s\\n' "$RIGHTHAND_SOCKET" "$RIGHTHAND_SESSION" > "$HOME/bridge"
echo RightHand-GitHub-CLI
read value
`, { mode: 0o700 })
    const install = await githubInstaller(home)
    install()
    return join(home, '.local/righthand/extension')
  })
  const manifest = join(profile, 'NativeMessagingHosts/dev.righthand.host.json')
  const registration = JSON.parse(await readFile(manifest, 'utf8'))
  assert.deepEqual(registration.allowed_origins, ['chrome-extension://' + id + '/'])
  await panel.locator('#start').click()
  await panel.locator('.xterm-rows').filter({ hasText: 'RightHand-GitHub-CLI' }).waitFor()

  const host = join(home, '.local/righthand/host')
  const [socket, session] = (await readFile(join(home, 'bridge'), 'utf8')).trim().split('\n')
  const client = new Client({ name: 'browser-test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: join(host, 'node'),
    args: [join(host, 'mcp.js'), socket, session],
  }))
  t.after(() => client.close())
  const call = (name, args = {}) => client.callTool({ name, arguments: args })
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

test('WebMCP от страницы не показывает недоступные инструменты или устаревшие ответы', async (t) => {
  const { ctx, panel } = await openExtension(t, undefined, ['--disable-blink-features=WebMCP,WebMCPTesting'])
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
    const ctx = await chromium.launchPersistentContext('', {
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
    t.after(() => ctx.close())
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
            if (connections === 3) fn({ type: 'agents', agents: ['claude', 'opencode'] })
          },
        },
        disconnect() {},
        onDisconnect: { addListener(fn) { self.disconnectHost = fn } },
        postMessage(m) {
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
    const tool = (action, target, input) =>
      worker.evaluate(
        ([action, target, input]) =>
          new Promise((resolve) => {
            self.resolve = resolve
            self.receive({ type: 'tool', id: '1', request: { action, target, input } })
          }),
        [action, target, input],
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
    await panel.locator('#settings').click()
    await panel
      .getByText(ru ? 'Снимки активной вкладки' : 'Screenshots of the active tab', { exact: true })
      .click()
    await panel.locator('#done').click()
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
        await panel.locator('#start').click()
        await panel.locator('.xterm').waitFor()
      }
    }
    assert.deepEqual(errors, [])
  })
}
