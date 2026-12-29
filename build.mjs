import { build } from 'esbuild'
import { cp, mkdtemp, rm, copyFile, mkdir, chmod, access, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import pkg from './package.json' with { type: 'json' }
import template from './extension/manifest.template.json' with { type: 'json' }
import en from './extension/locales/en.json' with { type: 'json' }
import ru from './extension/locales/ru.json' with { type: 'json' }

const manifest = { ...template, version: pkg.version, homepage_url: pkg.homepage }

const helper =
  'node_modules/node-pty/prebuilds/' + process.platform + '-' + process.arch + '/spawn-helper'
if (
  await access(helper).then(
    () => true,
    () => false,
  )
)
  await chmod(helper, 0o755)
await mkdir('dist/extension/fonts', { recursive: true })
await copyFile('node_modules/@fontsource/inter/LICENSE', 'dist/extension/fonts/LICENSE')
await copyFile('extension/panel.html', 'dist/extension/panel.html')
await writeFile('dist/extension/manifest.json', JSON.stringify(manifest, null, 2) + '\n')

await build({
  entryPoints: ['extension/panel.tsx', 'extension/worker.ts'],
  loader: { '.woff2': 'file', '.woff': 'file' },
  assetNames: 'fonts/[name]',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  bundle: true,
  outdir: 'dist/extension',
  target: 'chrome116',
})
await build({
  entryPoints: ['host/native.ts', 'host/mcp.ts', 'host/pi.ts'],
  platform: 'node',
  bundle: true,
  packages: 'external',
  format: 'esm',
  target: 'node22',
  outdir: 'dist/host',
})
await copyFile('host/instructions.md', 'dist/host/instructions.md')

await cp('extension/icons', 'dist/extension/icons', { recursive: true })
for (const [locale, messages] of Object.entries({ en, ru })) {
  const path = join('dist/extension/_locales', locale)
  await mkdir(path, { recursive: true })
  await writeFile(
    join(path, 'messages.json'),
    JSON.stringify({ description: { message: messages.description } }, null, 2),
  )
}
if (!process.argv.includes('--local')) {
  const stage = await mkdtemp(join(tmpdir(), 'righthand-store-'))
  try {
    for (const file of [
      'panel.html',
      'panel.js',
      'panel.css',
      'worker.js',
      'fonts',
      'icons',
      '_locales',
    ]) {
      await cp('dist/extension/' + file, join(stage, file), { recursive: true })
    }
    const { key, ...published } = manifest
    await writeFile(join(stage, 'manifest.json'), JSON.stringify(published, null, 2))
    const archive = resolve('dist/RightHand.zip')
    execFileSync('zip', ['-q', '-FS', '-r', archive, '.'], { cwd: stage })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
