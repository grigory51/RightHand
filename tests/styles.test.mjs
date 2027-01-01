import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDraft, createStyle, matchesPage, mergeStyles, siteStyles, trackChanges, userCss } from '../extension/style-model.ts'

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

test('Стиль для одной страницы учитывает только origin и точный путь', () => {
  const page = 'https://name:mode@rh.test:8443/docs/first.html?auth=private#footer'
  for (const create of [createStyle, createDraft]) {
    const style = create(page, 'Title', 'h1 {color:red}', 'page')
    assert.equal(style.scope, 'page')
    assert.equal(style.url, 'https://rh.test:8443/docs/first.html')
    assert.ok(matchesPage(style, new URL(page)))
    assert.ok(matchesPage(style, new URL(style.url + '?query#part')))
    for (const other of [style.url + '/', style.url + '2', 'https://rh.test/docs/first.html', 'https://rh.test:8443/'])
      assert.equal(matchesPage(style, new URL(other)), false)
    assert.doesNotMatch(userCss(style), /name:mode|private|footer/)
    const home = create('https://rh.test/#top', 'Home', 'body {color:red}', 'page')
    assert.ok(matchesPage(home, new URL('https://rh.test/?order=desc')))
    assert.equal(matchesPage(home, new URL('https://rh.test/item')), false)
  }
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

test('Слияние переносит правила со всех путей на один сайт в исходном порядке CSS', () => {
  const page = new URL('https://www.reg.ru/?private=1')
  const base = { ...createStyle(page.href, 'Тёмный графит', 'body { color: silver }'), enabled: true }
  const header = {
    ...createStyle(page.href, 'Тёмная шапка', 'header { color: white }'), enabled: true,
    scope: 'page', url: page.origin + '/whois',
  }
  const unrelated = { ...createStyle(page.href, 'Отступы', 'body { margin: 0 }'), enabled: true }
  const other = { ...createStyle('https://reg.ru/', header.name, header.css), enabled: true }
  const original = [base, unrelated, header, other]
  assert.deepEqual(siteStyles(original, page), [base, unrelated, header])
  assert.equal(matchesPage(header, page), false)
  const { style, next } = mergeStyles(original, page, [header.id, base.id], 'Тёмная тема')
  assert.deepEqual(next, [unrelated, style, other])
  const changed = trackChanges(original, next, {})
  assert.deepEqual(changed, { [style.id]: { replaces: [header.id] }, [header.id]: 'all', [base.id]: 'all' })
  const again = mergeStyles(next, page, [style.id, unrelated.id], 'Combined')
  assert.deepEqual(trackChanges(next, again.next, changed)[again.style.id], { replaces: [style.id, header.id] })
  assert.equal(style.name, 'Тёмная тема')
  assert.ok(!original.some((entry) => entry.id === style.id))
  assert.equal(style.css, base.css + '\n' + header.css)
  assert.equal(style.enabled, true)
  assert.equal(style.scope, 'site')
  assert.equal(style.url, 'https://www.reg.ru/')
  assert.ok(matchesPage(style, page))
  assert.ok(matchesPage(style, new URL(header.url)))
  assert.equal(matchesPage(style, new URL(other.url)), false)
  const local = mergeStyles(original, new URL(header.url + '?query=private'), [header.id, base.id], 'Local', true, 'page')
  assert.equal(local.style.url, header.url)
  assert.equal(local.style.scope, 'page')
  assert.equal(matchesPage(local.style, page), false)
  assert.equal(local.style.css, style.css)
  assert.deepEqual(original, [base, unrelated, header, other])
})

test('Слияние проверяет принадлежность, разные ID, состояние и размер до записи', () => {
  const page = new URL('https://rh.test/')
  const one = { ...createStyle(page.href, 'A', 'body { color: white }'), enabled: false }
  const two = { ...createStyle(page.href, 'A', 'h1 { color: red }'), enabled: true }
  const other = { ...createStyle('https://rh.test:8443/', 'A', two.css), enabled: true }
  const entries = [one, two, other]
  const ids = [one.id, two.id]
  for (const invalid of [[one.id], [one.id, one.id], [two.id, other.id], [two.id, crypto.randomUUID()]])
    assert.equal(mergeStyles(entries, page, invalid, 'B').error, 'styleNotFound')
  assert.equal(mergeStyles(entries, page, ids, 'B').error, 'styleMixedState')
  assert.equal(mergeStyles(entries, page, ids, 'B', true).style.enabled, true)
  assert.equal(mergeStyles(entries, page, ids, 'B', false).style.enabled, false)
  assert.equal(mergeStyles([one, { ...two, enabled: false }], page, ids, 'B').style.enabled, false)
  const large = { ...one, enabled: true, css: 'p'.repeat(65536 - two.css.length) }
  assert.equal(mergeStyles([large, two], page, ids, 'B').error, 'styleTooLarge')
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
