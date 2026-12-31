export type Style = {
  id: string
  name: string
  css: string
  url: string
  // Earlier builds also saved rules for individual pages and directories.
  scope: 'site' | 'page' | 'section'
}
export type SavedStyle = Style & { enabled: boolean }
export type Draft = Style & { scope: 'site'; visible: boolean; requested?: string }
export type StyleView = {
  saved: SavedStyle[]
  draft?: Draft
}
export type StyleChange =
  | { action: 'compare'; visible: boolean }
  | { action: 'save' | 'stylus' | 'discard' | 'remove' }
  | { action: 'toggle'; enabled: boolean }

export function createDraft(page: string, name: string, css: string): Draft {
  return {
    id: crypto.randomUUID(), name, css, visible: true,
    scope: 'site', url: new URL(page).origin + '/',
  }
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
