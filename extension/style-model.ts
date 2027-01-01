import type { SavedStyle, Style, StyleChanges, StyleScope } from '../style.js'

export type Draft = Style & { scope: StyleScope; visible: boolean }
export type StyleView = {
  origin: string
  backup?: 'loading' | 'retrying' | 'failed'
  saved: (SavedStyle & { matchesPage: boolean })[]
  draft?: Draft
}
export type StyleChange =
  | { action: 'compare'; visible: boolean }
  | { action: 'save' | 'stylus' | 'discard' | 'remove' | 'applySite' }
  | { action: 'toggle'; enabled: boolean }

export function styleScope(page: string, scope: StyleScope = 'site') {
  const { origin, pathname } = new URL(page)
  return { scope, url: origin + (scope === 'page' ? pathname : '/') }
}

export function createStyle(page: string, name: string, css: string, scope?: StyleScope) {
  return { id: crypto.randomUUID(), name, css, ...styleScope(page, scope) }
}

export function createDraft(page: string, name: string, css: string, scope?: StyleScope): Draft {
  return { ...createStyle(page, name, css, scope), visible: true }
}

export function siteStyles(styles: SavedStyle[], page: URL) {
  return styles.filter((style) => new URL(style.url).origin === page.origin)
}

export function mergeStyles(
  styles: SavedStyle[], page: URL, ids: string[], name: string, enabled?: boolean, scope?: StyleScope,
) {
  const selected = siteStyles(styles, page).filter((style) => ids.includes(style.id))
  if (ids.length < 2 || selected.length !== ids.length) return { error: 'styleNotFound' } as const
  if (enabled === undefined && selected.some((item) => item.enabled !== selected[0].enabled))
    return { error: 'styleMixedState' } as const

  // The saved order determines which declarations win, regardless of the order of the IDs.
  const css = selected.map((style) => style.css).join('\n')
  if (css.length > 65536) return { error: 'styleTooLarge' } as const
  const merged = { ...createStyle(page.href, name, css, scope), enabled: enabled ?? selected[0].enabled }
  const last = selected.at(-1)!
  const next = styles.flatMap((item) => item === last ? [merged] : selected.includes(item) ? [] : [item])
  return { style: merged, next }
}

export function trackChanges(saved: SavedStyle[], next: SavedStyle[], pending: StyleChanges): StyleChanges {
  const before = new Map(saved.map((style) => [style.id, style]))
  const changed = { ...pending }
  let inserted: string | undefined
  for (const style of next) {
    const { id } = style
    const previous = before.get(id)
    before.delete(id)
    if (!previous) {
      inserted = id
      changed[id] = 'all'
      continue
    }
    // A toggle in another profile must not overwrite more recent CSS in the shared backup.
    const edits = changed[id]
    if (previous === style || (edits && !Array.isArray(edits))) continue
    const fields = new Set(edits)
    for (const key of ['name', 'css', 'scope', 'enabled'] as const) {
      if (previous[key] !== style[key]) fields.add(key)
    }
    if (previous.url !== style.url) fields.add('scope')
    if (fields.size) changed[id] = [...fields]
  }
  // Only a merge both removes and inserts styles. It occupies the last removed rule's position,
  // including when that rule itself was merged while the host was offline.
  const last = [...before.keys()].at(-1)
  if (inserted && last) {
    const prior = changed[last]
    // The host may have committed the previous merge before the connection was interrupted.
    const earlier = prior && typeof prior === 'object' && 'replaces' in prior ? prior.replaces : []
    changed[inserted] = { replaces: [last, ...earlier] }
  }
  for (const id of before.keys()) changed[id] = 'all'
  return changed
}

export function matchesPage(style: Style, page: URL) {
  const url = page.origin + page.pathname
  return style.scope === 'page' ? url === style.url : url.startsWith(style.url)
}

export function userCss(style: Style) {
  const { url, scope } = style
  const name = style.name.replace(/[\x00-\x1f*/]/g, ' ').trim() || 'RightHand'
  const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const target = scope === 'page'
    ? 'regexp(' + JSON.stringify('^' + escaped + '([?#].*)?$') + ')'
    : 'url-prefix(' + JSON.stringify(url) + ')'
  return [
    '/* ==UserStyle==',
    '@name         ' + name,
    '@namespace    https://github.com/grigory51/RightHand/' + scope + '/' + encodeURIComponent(url),
    '@version      1.0.' + Date.now(),
    '==/UserStyle== */',
    '',
    '@-moz-document ' + target + ' {',
    style.css,
    '}',
    '',
  ].join('\n')
}
