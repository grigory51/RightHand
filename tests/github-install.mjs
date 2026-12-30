import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }

// Keep both installers and the host real. Only GitHub downloads use local files.
export async function githubInstaller(home) {
  const zip = join(home, 'RightHand.zip')
  execFileSync('zip', ['-qr', zip, '.'], { cwd: 'dist/extension' })
  await writeFile(join(home, 'curl'), `#!/bin/sh
set -eu
if [ "$2" = '=file' ]; then exec /usr/bin/curl "$@"; fi
test "$2" = '=https'
test "$5" = -o
case "$4" in
  https://github.com/grigory51/RightHand/releases/latest/download/RightHand.zip)
    cp "$HOME/RightHand.zip" "$6" ;;
  https://github.com/grigory51/RightHand/releases/download/v${pkg.version}/install.sh)
    cp "$TEST_INSTALLER" "$6" ;;
  *) echo "Unexpected request $4" >&2; exit 1 ;;
esac
`, { mode: 0o700 })
  const input = await readFile('install.sh')
  return (installer = resolve('dist/install.sh')) => execFileSync('/bin/sh', ['-s'], {
    cwd: home,
    env: { HOME: home, PATH: home + ':/usr/bin:/bin', TEST_INSTALLER: installer },
    input,
    stdio: 'pipe',
    encoding: 'utf8',
  })
}
