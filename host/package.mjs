import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import pkg from '../package.json' with { type: 'json' }

const targets = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']
const target = process.platform + '-' + process.arch
const archive = (platform) => 'RightHand-host-' + platform + '.tar.gz'

async function pack() {
  if (!targets.includes(target)) throw Error('Unsupported host platform: ' + target)
  const tmp = await mkdtemp(resolve('dist/host-package-'))
  const stage = join(tmp, 'bundle')
  try {
    await mkdir(stage)
    await copyFile(process.execPath, join(stage, 'node'))
    let license = await readFile(resolve(dirname(process.execPath), '../LICENSE'), 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!license?.includes('Copyright Node.js contributors')) {
      const url = 'https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE'
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
      if (!response.ok) throw Error('Cannot download ' + url + ' (HTTP ' + response.status + ')')
      license = await response.text()
      if (!license.includes('Copyright Node.js contributors')) throw Error('Invalid Node.js license')
    }
    await writeFile(join(stage, 'LICENSE.node'), license)
    await copyFile('LICENSE', join(stage, 'LICENSE'))
    await writeFile(
      join(stage, 'package.json'),
      JSON.stringify({ type: 'module', version: pkg.version, license: pkg.license }),
    )
    await copyFile('host/register.mjs', join(stage, 'register.mjs'))
    for (const file of ['native.js', 'mcp.js', 'pi.js', 'instructions.md', 'NOTICE.txt'])
      await copyFile(join('dist/host', file), join(stage, file))

    const pty = 'node_modules/node-pty'
    const module = join(stage, pty)
    await mkdir(join(module, 'build/Release'), { recursive: true })
    for (const file of ['LICENSE', 'package.json', 'lib'])
      await cp(join(pty, file), join(module, file), {
        recursive: true,
        filter: (file) => !file.endsWith('.map') && !file.endsWith('.test.js'),
      })
    const mac = process.platform === 'darwin'
    const native = join(pty, mac ? 'prebuilds/' + target : 'build/Release')
    await copyFile(join(native, 'pty.node'), join(module, 'build/Release/pty.node'))
    if (mac) {
      const helper = join(module, 'build/Release/spawn-helper')
      await copyFile(join(native, 'spawn-helper'), helper)
      await chmod(helper, 0o755)
    }
    const output = join(tmp, archive(target))
    execFileSync('tar', ['-czf', output, '-C', stage, '.'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
    await rename(output, resolve('dist', archive(target)))
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

// Each runner tests its own installer. A release must have all four verified archives.
const release = process.argv.includes('--release')
if (!release) await pack()
const checksums = []
for (const platform of release ? targets : [target]) {
  const file = archive(platform)
  const hash = createHash('sha256').update(await readFile(join('dist', file))).digest('hex')
  checksums.push(hash + '  ' + file)
}
const base = release ? pkg.homepage + '/releases/download/v' + pkg.version : pathToFileURL(resolve('dist')).href
const installer = (await readFile('host/install.sh', 'utf8'))
  .replace('@RELEASE@', () => base.replaceAll("'", '%27'))
  .replace('@PROTOCOL@', release ? 'https' : 'file')
  .replace('@SHA256@', checksums.join('\n'))
const temp = 'dist/install.sh.' + process.pid
await writeFile(temp, installer)
await rename(temp, 'dist/install.sh')
