import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { githubInstaller } from './github-install.mjs'

async function openExtension(t, install) {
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
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  })
  const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const id = new URL(worker.url()).hostname
  const panel = await ctx.newPage()
  panel.setDefaultTimeout(6000)
  await panel.setViewportSize({ width: 340, height: 620 })
  await panel.goto('chrome-extension://' + id + '/panel.html', { waitUntil: 'domcontentloaded' })
  return { home, profile, ctx, id, panel }
}

test('Chrome подключается к хосту сразу после установки из GitHub', async (t) => {
  const { profile, id, panel } = await openExtension(t, async (home) => {
    await writeFile(join(home, 'codex'), '#!/bin/sh\necho RightHand-GitHub-CLI\nread value\n', { mode: 0o700 })
    const install = await githubInstaller(home)
    install()
    return join(home, '.local/righthand/extension')
  })
  const manifest = join(profile, 'NativeMessagingHosts/dev.righthand.host.json')
  const registration = JSON.parse(await readFile(manifest, 'utf8'))
  assert.deepEqual(registration.allowed_origins, ['chrome-extension://' + id + '/'])
  await panel.locator('#start').click()
  await panel.locator('.xterm-rows').filter({ hasText: 'RightHand-GitHub-CLI' }).waitFor()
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

for (const locale of ['ru-RU', 'en-US', 'de-DE']) {
  test('Панель, разрешения, навигация и возврат в терминал — ' + locale, async (t) => {
    const dir = resolve('dist/extension')
    const ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      locale,
      headless: true,
      executablePath: process.env.CHROMIUM_PATH,
      args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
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
    const tool = (action, target) =>
      worker.evaluate(
        ([action, target]) =>
          new Promise((resolve) => {
            self.resolve = resolve
            self.receive({ type: 'tool', id: '1', request: { action, target } })
          }),
        [action, target],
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
          getTools: async () => [{ name: 'demo' }],
          executeTool: async () => ({ ok: true }),
        },
      }),
    )
    assert.deepEqual(JSON.parse((await tool('web_call', 'demo')).text), { ok: true })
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
