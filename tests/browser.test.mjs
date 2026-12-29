import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

test('Первое подключение, отказ для чужого ID и восстановление через команду панели', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'righthand-browser-'))
  const dir = resolve('dist/extension')
  const profile = join(home, process.platform === 'darwin'
    ? 'Library/Application Support/Google/Chrome'
    : '.config/google-chrome')
  const ctx = await chromium.launchPersistentContext(profile, {
    env: { ...process.env, HOME: home },
    locale: 'en-US',
    headless: true,
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  })
  t.after(async () => {
    await ctx.close()
    await rm(home, { recursive: true, force: true })
  })
  const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const id = new URL(worker.url()).hostname
  const panel = await ctx.newPage()
  panel.setDefaultTimeout(6000)
  await panel.setViewportSize({ width: 340, height: 620 })
  await panel.goto('chrome-extension://' + id + '/panel.html', { waitUntil: 'domcontentloaded' })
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
  await writeFile(join(home, 'codex'), '#!/bin/sh\necho RightHand-test-CLI\nread value\n', { mode: 0o700 })
  const shell = process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh'
  execFileSync(shell, ['-f', '-c', command], {
    cwd: home,
    env: { HOME: home, PATH: home + ':/usr/bin:/bin' },
    stdio: 'pipe',
  })
  await panel.bringToFront()
  await panel.locator('#start').click()
  await panel.locator('.xterm-rows').filter({ hasText: 'RightHand-test-CLI' }).waitFor()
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
        onDisconnect: { addListener() {} },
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
    await panel.locator('#pick').click()
    await picking.waitFor()
    await tab.locator('h1').click()
    await tab.locator('a').click()
    await tab.keyboard.press('Enter')
    await panel.locator('.attachments').waitFor()
    assert.equal(tab.url(), 'https://rh.test/')
    assert.deepEqual(
      JSON.parse((await tool('selection')).text).map((item) => item.label),
      ['Build log', 'Open log'],
    )
    assert.doesNotMatch(await panel.locator('.attachments').innerText(), /selector/)
    const tags = panel.locator('.attachments').getByRole('button')
    assert.equal(await tags.count(), 2)
    assert.equal((await tags.first().boundingBox()).y, (await tags.last().boundingBox()).y)
    await panel.getByRole('button', { name: ru ? 'Убрать Build log' : 'Remove Build log' }).click()
    await panel.locator('#pick').click()
    await picking.waitFor()
    await tab.locator('h1').click()
    await tab.keyboard.press('Escape')
    await picking.waitFor({ state: 'hidden' })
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
    assert.equal((await tool('selection')).text, ru ? 'Ничего не выбрано' : 'Nothing selected')
    assert.equal(tab.url(), 'https://rh.test/')
    await other.close()
    await tab.bringToFront()
    await panel.locator('#title').filter({ hasText: 'Build' }).waitFor()
    await panel.locator('.toolbar > img').waitFor()
    const cancelled = tool('click', '#open')
    await dialog.waitFor()
    await panel.keyboard.press('Escape')
    assert.ok((await cancelled).error)
    await dialog.waitFor({ state: 'hidden' })
    const click = tool('click', '#open')
    await panel.locator('#allow').click()
    const res = await click
    await tab.waitForURL('**/two', { timeout: 3000 })
    const after = await tool('read')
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
    const evaluate = tool('evaluate', 'document.title')
    await panel.locator('#allow').click()
    assert.equal(JSON.parse((await evaluate).text).result.value, 'Details')
    await worker.evaluate(() => {
      const now = Date.now()
      Date.now = () => now + 960000
    })
    const second = tool('evaluate', 'document.title')
    await panel.locator('#deny').click()
    assert.ok((await second).error)
    assert.deepEqual(errors, [])
  })
}
