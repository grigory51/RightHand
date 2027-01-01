import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { savedStyle, styleChanges, type SavedStyle, type StyleChanges } from '../style.js'
import type { StyleBackup } from '../protocol.js'

const root = join(homedir(), '.local/righthand')
const path = join(root, 'styles.json')
const lock = join(root, '.styles.lock')
const limit = 10 * 1024 * 1024
const styles = z.array(savedStyle).refine((items) => new Set(items.map(({ id }) => id)).size === items.length)
const backup = z.strictObject({ version: z.literal(1), styles })

async function load(): Promise<SavedStyle[] | undefined> {
  const info = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return
  if (!info.isFile() || info.size > limit) throw Error('Invalid style backup file')
  return backup.parse(JSON.parse(await readFile(path, 'utf8'))).styles
}

// POSIX rename cannot replace a non-empty directory. Each writer can publish only its own file,
// even if another host reclaimed a stale reservation after a crash.
async function reserve() {
  const id = randomUUID()
  const staging = join(root, '.styles.' + id)
  await mkdir(staging, { mode: 0o700 })
  try {
    await writeFile(join(staging, id), '', { flag: 'wx', mode: 0o600 })
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(staging, lock)
        return join(lock, id)
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException
        if ((code !== 'ENOTEMPTY' && code !== 'EEXIST') || attempt >= 40) throw error
        const [owner] = await readdir(lock).catch((reason) => {
          if (reason.code !== 'ENOENT') throw reason
          return []
        })
        if (!owner) continue
        if (!z.uuid().safeParse(owner).success) throw error
        const file = join(lock, owner)
        const info = await lstat(file).catch((reason) => {
          if (reason.code !== 'ENOENT') throw reason
        })
        if (info?.isFile() && Date.now() - info.mtimeMs > 60000) await rm(file, { force: true })
        else await delay(50)
      }
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

function merge(previous: SavedStyle[], local: SavedStyle[], changed: StyleChanges) {
  const stored = new Map(previous.map((style) => [style.id, style]))
  const ids = new Set(local.map(({ id }) => id))
  for (const style of local) {
    const { id } = style
    const fields = changed[id]
    if (!fields) continue
    // Replacing a Map value keeps the original cascade position, including rules unknown to this profile.
    if (fields === 'all') stored.set(id, style)
    else if ('replaces' in fields) {
      const slot = fields.replaces.find((key) => stored.has(key) && !ids.has(key))
      stored.set(stored.has(id) ? id : slot ?? id, style)
    } else {
      const current = stored.get(id)
      if (!current) continue
      for (const key of fields) {
        if (key === 'scope') current.url = style.url
        Object.assign(current, { [key]: style[key] })
      }
    }
  }
  return [...stored.values()].filter(({ id }) => !changed[id] || ids.has(id))
}

export async function syncStyles(request: StyleBackup): Promise<SavedStyle[]> {
  const local = styles.parse(request.styles)
  const changed = styleChanges.parse(request.changed)
  if (!Object.keys(changed).length) {
    const stored = await load()
    if (stored || !local.length) return stored ?? []
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const temporary = await reserve()
  try {
    const previous = await load()
    const next = previous ? merge(previous, local, changed) : local
    const data = JSON.stringify({ version: 1, styles: next })
    if (Buffer.byteLength(data) > limit) throw Error('Style backup exceeds storage limit')
    await writeFile(temporary, data, { flag: 'r+', flush: true })
    await rename(temporary, path)
    return next
  } finally {
    await rm(temporary, { force: true })
    await rmdir(lock).catch((error) => {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
    })
  }
}
