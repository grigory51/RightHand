import type { browser } from './api.js'

type StyleWorld = { chrome: typeof browser; rightHandStyles?: Set<string> }

// These functions run in the document's isolated world without module bindings.
export function readStyleDocument(origin: string) {
  if (location.origin !== origin) return
  const isolated = globalThis as unknown as StyleWorld
  return { url: location.href, layers: [...(isolated.rightHandStyles ?? [])] }
}

export function trackStyle(css: string, enabled: boolean) {
  const isolated = globalThis as unknown as StyleWorld
  if (!enabled) {
    isolated.rightHandStyles?.delete(css)
    return
  }
  if (!isolated.rightHandStyles) {
    const layers = isolated.rightHandStyles = new Set<string>()
    // A cached document can retain injected CSS after its tab has discarded the draft.
    window.addEventListener('pageshow', (event) => {
      if (event.isTrusted && event.persisted && layers.size && isolated.chrome.runtime?.id) {
        void isolated.chrome.runtime.sendMessage({ type: 'restoredStyles', layers: [...layers] }).catch(console.warn)
      }
    })
  }
  isolated.rightHandStyles.add(css)
}

export function inspectStyles(href: string, selectors: string[]) {
  if (location.href !== href) return
  const elements = selectors.slice(0, 12).map((selector) => {
    const matches = document.querySelectorAll(selector)
    const element = matches[0]
    if (!element) return { selector, count: 0 }
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const properties = [
      'display', 'position', 'color', 'background-color', 'width', 'max-width', 'height',
      'margin', 'padding', 'gap', 'font-size', 'font-family', 'font-weight', 'line-height',
      'grid-template-columns', 'flex-direction', 'overflow',
    ]
    return {
      selector,
      count: matches.length,
      tag: element.localName,
      classes: Array.from(element.classList).slice(0, 12).map((name) => name.slice(0, 100)),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      computed: Object.fromEntries(properties.map((key) => [key, style.getPropertyValue(key).slice(0, 250)])),
    }
  })
  return { viewport: { width: innerWidth, height: innerHeight }, elements }
}

export function prepareStyle(href: string, css: string, mode: 'preview' | 'saved') {
  if (location.href !== href) return
  const preview = mode === 'preview'
  if (!css || css.length > (preview ? 16000 : 65536) || css.includes('@')) return { error: 'invalidStyle' } as const
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  if (!sheet.cssRules.length) return { error: 'invalidStyle' } as const
  if (preview && sheet.cssRules.length > 100) return { error: 'styleTooLarge' } as const
  const properties = /^(?:(?:background|border|column|flex|font|grid|inset|margin|outline|overflow|padding|scroll-margin|scroll-padding|text)(?:-[a-z-]+)?|(?:min-|max-)?(?:width|height|inline-size|block-size)|(?:align|justify|place)-(?:content|items|self)|aspect-ratio|bottom|box-shadow|box-sizing|clear|color|color-scheme|display|float|gap|left|letter-spacing|line-height|list-style-type|object-fit|object-position|opacity|order|position|right|row-gap|table-layout|top|transform|transform-origin|vertical-align|visibility|white-space|word-break|word-spacing|word-wrap|z-index|-webkit-line-clamp)$/
  const functions = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|calc|min|max|clamp|minmax|repeat|fit-content|(?:repeating-)?(?:linear|radial|conic)-gradient|(?:translate|scale|rotate)[xyz]?)$/i
  const rules: string[] = []
  const counts: number[] = []
  for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule) || rule.cssRules?.length || !rule.style.length)
      return { error: 'invalidStyle' } as const
    // Rebuild from parsed longhands so discarded declarations cannot reappear on export.
    const normalized = document.createElement('span').style
    for (const property of rule.style) {
      const value = rule.style.getPropertyValue(property)
      if (!properties.test(property) || !value || value.includes('\\') ||
          Array.from(value.matchAll(/([\w-]+)\(/g)).some(([, name]) => !functions.test(name)))
        return { error: 'invalidStyle' } as const
      normalized.setProperty(property, value, 'important')
    }
    if (preview) counts.push(document.querySelectorAll(rule.selectorText).length)
    rules.push(rule.selectorText + ' { ' + normalized.cssText + ' }')
  }
  // Saved site styles may target only elements on other paths.
  if (preview && !counts.some(Boolean)) return { error: 'styleNoMatch' } as const
  const result = rules.join('\n')
  if (result.length > (preview ? 32000 : 65536)) return { error: 'styleTooLarge' } as const
  return { css: result, counts }
}
