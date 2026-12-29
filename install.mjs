import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
const { key } = JSON.parse(await readFile('dist/extension/manifest.json', 'utf8'))
const devId = createHash('sha256')
  .update(Buffer.from(key, 'base64'))
  .digest('hex')
  .slice(0, 32)
  .replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)))
const id = process.argv[2] ?? devId
if (!/^[a-p]{32}$/.test(id)) throw Error('Некорректный ID расширения')
const folders =
  process.platform === 'darwin'
    ? ['Library/Application Support/Google/Chrome', 'Library/Application Support/Yandex/YandexBrowser']
    : ['.config/google-chrome', '.config/yandex-browser']
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
const path = resolve('dist/righthand')
await writeFile(
  path,
  '#!/bin/sh\nexport PATH=' +
    quote(process.env.PATH) +
    '\nexec ' +
    quote(process.execPath) +
    ' ' +
    quote(resolve('dist/host/native.js')) +
    ' "$@"\n',
  { mode: 0o700 },
)
const host = {
  name: 'dev.righthand.host',
  description: 'RightHand PTY',
  type: 'stdio',
  path,
  allowed_origins: ['chrome-extension://' + id + '/'],
}
for (const folder of folders) {
  const dir = join(homedir(), folder, 'NativeMessagingHosts')
  await mkdir(dir, { recursive: true })
  const file = join(dir, host.name + '.json')
  await writeFile(file, JSON.stringify(host, null, 2))
  console.log(file)
}
console.log('Хост зарегистрирован для расширения', id)
