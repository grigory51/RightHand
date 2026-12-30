import { build } from 'esbuild'
import { cp, mkdtemp, rm, copyFile, mkdir, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import pkg from './package.json' with { type: 'json' }
import template from './extension/manifest.template.json' with { type: 'json' }
import en from './extension/locales/en.json' with { type: 'json' }
import ru from './extension/locales/ru.json' with { type: 'json' }

const manifest = { ...template, version: pkg.version, homepage_url: pkg.homepage }
const local = process.argv.includes('--local')

await mkdir('dist/extension/fonts', { recursive: true })
await copyFile('LICENSE', 'dist/extension/LICENSE')
await copyFile('node_modules/@fontsource/inter/LICENSE', 'dist/extension/fonts/LICENSE')
await copyFile('extension/panel.html', 'dist/extension/panel.html')
await writeFile('dist/extension/manifest.json', JSON.stringify(manifest, null, 2) + '\n')

await build({
  entryPoints: ['extension/panel.tsx', 'extension/worker.ts'],
  loader: { '.woff2': 'file', '.woff': 'file' },
  assetNames: 'fonts/[name]',
  minify: true,
  define: {
    'process.env.NODE_ENV': '"production"',
    LOCAL_INSTALLER: JSON.stringify(local ? pathToFileURL(resolve('dist/install.sh')).href : ''),
  },
  bundle: true,
  outdir: 'dist/extension',
  target: 'chrome116',
})
await cp('extension/icons', 'dist/extension/icons', { recursive: true })
for (const [locale, messages] of Object.entries({ en, ru })) {
  const path = join('dist/extension/_locales', locale)
  await mkdir(path, { recursive: true })
  await writeFile(
    join(path, 'messages.json'),
    JSON.stringify({ description: { message: messages.description } }, null, 2),
  )
}
if (!local) {
  const stage = await mkdtemp(join(tmpdir(), 'righthand-store-'))
  try {
    for (const file of [
      'LICENSE',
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
    await copyFile('dist/extension/manifest.json', join(stage, 'manifest.json'))
    const archive = resolve('dist/RightHand.zip')
    execFileSync('zip', ['-q', '-FS', '-r', archive, '.'], { cwd: stage })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
