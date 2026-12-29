import { build } from 'esbuild'
import { access, chmod, copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const helper =
  'node_modules/node-pty/prebuilds/' + process.platform + '-' + process.arch + '/spawn-helper'
if (
  await access(helper).then(
    () => true,
    () => false,
  )
)
  await chmod(helper, 0o755)

const { metafile } = await build({
  entryPoints: ['host/native.ts', 'host/mcp.ts', 'host/pi.ts'],
  platform: 'node',
  bundle: true,
  external: ['node-pty'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" },
  metafile: true,
  format: 'esm',
  target: 'node22',
  outdir: 'dist/host',
})
await copyFile('host/instructions.md', 'dist/host/instructions.md')
const dependencies = new Set(
  Object.keys(metafile.inputs)
    .map((file) => file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1])
    .filter(Boolean),
)
const licenses = await Promise.all(
  [...dependencies].map(async (dir) => dir + '\n' + (await readFile(join(dir, 'LICENSE'), 'utf8'))),
)
await writeFile('dist/host/NOTICE.txt', licenses.join('\n\n'))
