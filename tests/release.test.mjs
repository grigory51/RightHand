import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Релиз по команде синхронизирует пакет, lock-файл, main и аннотированный тег', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'righthand-release-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'project')
  const remote = join(root, 'origin.git')
  const env = {
    HOME: root,
    PATH: process.env.PATH,
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'RightHand',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'RightHand',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  }
  const run = (command, ...args) =>
    execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  execFileSync('git', ['init', '-q', '-b', 'main', cwd], { env })
  run('git', 'init', '--bare', '-b', 'main', remote)
  run('git', 'remote', 'add', 'origin', remote)
  await copyFile('Makefile', join(cwd, 'Makefile'))
  const pkg = { name: 'fixture', version: '1.2.3', private: true }
  await writeFile(join(cwd, 'package.json'), JSON.stringify(pkg))
  await writeFile(
    join(cwd, 'package-lock.json'),
    JSON.stringify({ ...pkg, lockfileVersion: 3, packages: { '': pkg } }),
  )
  run('git', 'add', '.')
  run('git', 'commit', '-m', 'Initial')
  run('git', 'tag', '-a', 'v1.2.3', '-m', 'v1.2.3')
  run('git', 'push', '--tags', 'origin', 'main')
  assert.throws(() => run('make', 'release', 'BUMP=invalid'), /BUMP must be/)
  const local = join(cwd, 'uncommitted')
  await writeFile(local, 'local')
  assert.throws(() => run('make', 'release'), /Working tree is dirty/)
  await rm(local)
  for (const [bump, version] of [
    [[], '1.2.4'],
    [['BUMP=minor'], '1.3.0'],
    [['BUMP=major'], '2.0.0'],
  ]) {
    run('make', 'release', ...bump)
    const tag = 'v' + version
    const lock = JSON.parse(await readFile(join(cwd, 'package-lock.json'), 'utf8'))
    assert.equal(JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8')).version, version)
    assert.equal(lock.version, version)
    assert.equal(lock.packages[''].version, version)
    assert.equal(run('git', 'status', '--porcelain'), '')
    assert.equal(run('git', '-C', remote, 'cat-file', '-t', tag), 'tag')
    assert.equal(run('git', '-C', remote, 'rev-parse', tag + '^{}'), run('git', 'rev-parse', 'HEAD'))
    assert.equal(run('git', '-C', remote, 'rev-parse', 'main'), run('git', 'rev-parse', 'HEAD'))
  }
})
