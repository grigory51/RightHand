import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { githubInstaller } from './github-install.mjs'

test('Установка из GitHub сохраняет папку и откатывается при ошибке хоста', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'righthand-github-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = join(root, "Developer's home")
  await mkdir(home)
  const install = await githubInstaller(home)
  const target = join(home, '.local/righthand/extension')
  const panel = join(target, 'panel.js')
  const failure = join(home, 'failure.sh')
  await writeFile(failure, 'echo "Host failed" >&2; exit 1\n')
  assert.throws(() => install(failure), /Host failed/)
  await assert.rejects(access(target), { code: 'ENOENT' })
  assert.ok(install().includes(target))
  const license = await readFile('LICENSE', 'utf8')
  for (const dir of ['extension', 'host']) {
    assert.equal(await readFile(join(home, '.local/righthand', dir, 'LICENSE'), 'utf8'), license)
  }
  const original = await readFile(panel)
  await writeFile(panel, 'previous build')
  assert.throws(() => install(failure), /Host failed/)
  assert.equal(await readFile(panel, 'utf8'), 'previous build')
  const interrupted = join(home, 'interrupted.sh')
  await writeFile(interrupted, 'kill -TERM "$PPID"\nexit 1\n')
  assert.throws(() => install(interrupted))
  assert.equal(await readFile(panel, 'utf8'), 'previous build')
  await writeFile(interrupted, 'kill -TERM "$PPID"\nexit 0\n')
  install(interrupted)
  assert.deepEqual(await readFile(panel), original)
  await rm(join(target, '.righthand'))
  assert.throws(() => install(), /unknown installation/)
  assert.deepEqual(await readFile(panel), original)
})

test('Установщик проверяет архив и привязывает готовый хост только к текущей копии', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'righthand-install-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = join(root, "Developer's home")
  const bin = join(home, 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  const env = { HOME: home, PATH: bin + ':/usr/bin:/bin' }
  const folders = process.platform === 'darwin'
    ? ['Library/Application Support/Google/Chrome', 'Library/Application Support/Yandex/YandexBrowser']
    : ['.config/google-chrome', '.config/yandex-browser']
  const files = folders.map((dir) => join(home, dir, 'NativeMessagingHosts/dev.righthand.host.json'))
  const archive = 'RightHand-host-' + process.platform + '-' + process.arch + '.tar.gz'
  await copyFile(join('dist', archive), join(root, archive))
  const script = (await readFile('dist/install.sh', 'utf8')).replace(
    pathToFileURL(resolve('dist')).href.replaceAll("'", '%27'),
    pathToFileURL(root).href.replaceAll("'", '%27'),
  )
  const install = (id, input = script) =>
    execFileSync('/bin/sh', ['-s', '--', id], { cwd: home, env, input, stdio: 'pipe' })
  const id = 'abcdefghijklmnop'.repeat(2)
  assert.throws(() => install('--update'), /Install RightHand first/)
  assert.throws(() => install(''))
  assert.throws(() => install('a'.repeat(31) + '*'))
  assert.throws(() => install(id, script.replace(/^[a-f0-9]{64}/m, '0'.repeat(64))), /verification/)
  for (const file of files) await assert.rejects(access(file), { code: 'ENOENT' })
  const host = join(home, '.local/righthand/host')
  await mkdir(files[1], { recursive: true })
  assert.throws(() => install(id), /EISDIR/)
  await assert.rejects(access(files[0]), { code: 'ENOENT' })
  await assert.rejects(access(host), { code: 'ENOENT' })
  await rm(files[1], { recursive: true })
  for (const current of [id, 'p'.repeat(32)]) {
    install(current)
    for (const file of files) {
      const registration = JSON.parse(await readFile(file, 'utf8'))
      assert.deepEqual(registration.allowed_origins, ['chrome-extension://' + current + '/'])
      assert.equal(registration.path, join(home, '.local/righthand/host/righthand'))
      assert.equal(registration.name, 'dev.righthand.host')
      assert.equal(registration.type, 'stdio')
    }
  }
  const registrationFiles = [...files, join(host, 'righthand')]
  const registrations = () => Promise.all(registrationFiles.map((file) => readFile(file, 'utf8')))
  const original = await registrations()
  const backupPath = join(home, '.local/righthand/styles.json')
  const backup = JSON.stringify({ version: 1, styles: [] })
  await writeFile(backupPath, backup)
  await writeFile(join(host, 'instructions.md'), 'previous build')
  execFileSync('/bin/sh', ['-s', '--', '--update'], {
    cwd: home,
    env: { HOME: home, PATH: '/usr/bin:/bin' },
    input: script,
    stdio: 'pipe',
  })
  assert.deepEqual(await registrations(), original)
  assert.equal(await readFile(backupPath, 'utf8'), backup)
  assert.equal(await readFile(join(host, 'instructions.md'), 'utf8'), await readFile('host/instructions.md', 'utf8'))
  const frame = execFileSync(join(host, 'righthand'), [], {
    cwd: host,
    env: { HOME: home, PATH: '/usr/bin:/bin' },
    input: '',
    timeout: 5000,
  })
  assert.equal(frame.readUInt32LE(0), frame.length - 4)
  assert.deepEqual(JSON.parse(frame.subarray(4)), {
    type: 'agents', agents: ['codex'], styles: 'crud', resume: true, sessionList: true, styleBackup: true,
  })
  const client = new Client({ name: 'installation-test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: join(host, 'node'),
    args: [join(host, 'mcp.js')],
    cwd: host,
    env,
  }))
  t.after(() => client.close())
  const { version } = JSON.parse(await readFile(resolve('package.json'), 'utf8'))
  assert.equal(client.getServerVersion().version, version)
  const tools = (await client.listTools()).tools.map((tool) => tool.name)
  for (const name of [
    'read_page', 'style.inspect', 'style.preview', 'style.save', 'style.discard',
    'style.list', 'style.get', 'style.create', 'style.update', 'style.delete', 'style.merge',
  ]) {
    assert.ok(tools.includes(name), `Missing installed MCP tool: ${name}`)
  }
})
