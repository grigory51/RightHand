import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const id = process.argv[2]
if (!id || !/^[a-p]{32}$/.test(id)) throw Error('Invalid RightHand extension ID')
const folders =
  process.platform === 'darwin'
    ? ['Library/Application Support/Google/Chrome', 'Library/Application Support/Yandex/YandexBrowser']
    : ['.config/google-chrome', '.config/yandex-browser']
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
async function replace(file, content, mode) {
  const tmp = file + '.' + process.pid
  await writeFile(tmp, content, { mode, flag: 'wx' })
  try {
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}
const path = join(import.meta.dirname, 'righthand')
await replace(
  path,
  '#!/bin/sh\nexport PATH=' +
    quote(process.env.PATH) +
    '\nexec ' +
    quote(process.execPath) +
    ' ' +
    quote(join(import.meta.dirname, 'native.js')) +
    ' "$@"\n',
  0o700,
)
const host = {
  name: 'dev.righthand.host',
  description: 'RightHand PTY',
  type: 'stdio',
  path,
  allowed_origins: ['chrome-extension://' + id + '/'],
}
const registrations = []
for (const folder of folders) {
  const dir = join(homedir(), folder, 'NativeMessagingHosts')
  await mkdir(dir, { recursive: true })
  const file = join(dir, host.name + '.json')
  const previous = await readFile(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  registrations.push({ file, previous })
}
const replaced = []
try {
  for (const entry of registrations) {
    await replace(entry.file, JSON.stringify(host, null, 2) + '\n', 0o600)
    replaced.push(entry)
  }
} catch (error) {
  for (const { file, previous } of replaced) {
    if (previous) await replace(file, previous, 0o600)
    else await rm(file)
  }
  throw error
}
console.log('RightHand is ready. Return to the browser panel.')
