import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDraft, matchesPage, userCss } from '../extension/style-model.ts'

test('Новый стиль и UserCSS охватывают все пути только на исходном сайте', () => {
  const page = 'https://name:mode@rh.test:8443/docs/first.html?auth=private#footer'
  const draft = createDraft(page, 'Title', 'h1 {color:red}')
  assert.equal(draft.scope, 'site')
  assert.equal(draft.url, 'https://rh.test:8443/')
  for (const path of ['/', '/docs/second', '/shop?q=1#cart'])
    assert.ok(matchesPage(draft, new URL(path, page)))
  for (const other of ['https://rh.test', 'http://rh.test:8443', 'https://sub.rh.test:8443', 'https://rh.test.example:8443'])
    assert.equal(matchesPage(draft, new URL(other + '/docs/first.html')), false)
  const css = userCss(draft)
  assert.ok(css.includes('url-prefix("https://rh.test:8443/")'))
  assert.doesNotMatch(css, /name:mode|docs|private|footer/)
})

test('Старые стили не расширяют область действия при обновлении', () => {
  const page = { scope: 'page', url: 'https://rh.test/docs/first' }
  const section = { scope: 'section', url: 'https://rh.test/docs/' }
  assert.ok(matchesPage(page, new URL(page.url + '?query#part')))
  assert.equal(matchesPage(page, new URL(page.url + '/second')), false)
  assert.ok(matchesPage(section, new URL(page.url)))
  assert.equal(matchesPage(section, new URL('https://rh.test/docstrings/first')), false)
  assert.equal(matchesPage({ scope: 'page', url: 'https://rh.test/' }, new URL(page.url)), false)
})

test('UserCSS сохраняет область, экранирует путь и не допускает подмену метаданных', () => {
  const page = 'https://rh.test:8000/docs/(a+b).[1]'
  const style = { name: 'Title */\n@updateURL unsafe', css: 'h1 {color:red}', url: page, scope: 'page' }
  const css = userCss(style)
  assert.ok(!css.includes('\n@updateURL'))
  assert.ok(!css.includes('Title */'))
  assert.ok(css.includes(style.css))
  const rule = new RegExp(JSON.parse(css.match(/regexp\((.+)\) \{/)[1]))
  assert.ok(rule.test(page + '?sort=text#footer'))
  assert.ok(rule.test(page))
  assert.ok(!rule.test(page + '2'))
  assert.ok(!rule.test('https://rhXtest:8000/docs/ab.1'))
  const prefix = userCss({ ...style, url: 'https://rh.test:8000/docs/', scope: 'section' })
  assert.ok(prefix.includes('url-prefix("https://rh.test:8000/docs/")'))
})
