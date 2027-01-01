import { browser as chrome, type StoredStyles, type Tab } from './api.js'
import { t } from './i18n.js'
import { inspectStyles, prepareStyle, readStyleDocument, trackStyle } from './style-page.js'
import {
  createDraft, createStyle, matchesPage, mergeStyles, styleScope, siteStyles, trackChanges, userCss,
  type Draft, type StyleChange, type StyleView,
} from './style-model.js'
import type { SavedStyle, Style } from '../style.js'
import type { Request, StyleBackup, StyleWrite } from '../protocol.js'

type DocumentTarget = { tabId: number; documentIds: string[] }
type StyleDocument = { target: DocumentTarget; url: string; layers: string[] }
// The CSS layer survives navigation within its scope. MCP handles belong to one document.
type Preview = Draft & { previewId: string }
type Context = {
  id: string
  url: string
  target: DocumentTarget
  draft?: Preview
}
const contexts = new Map<number, Context>()
let saved: SavedStyle[] = []
type Backup = (input: Pick<StyleBackup, 'styles' | 'changed' | 'restore'>) => Promise<SavedStyle[]>
let backup: Backup | undefined
let backupStatus: StyleView['backup']
let edits: NonNullable<StoredStyles['styleBackup']>
export const ready = chrome.storage.local.get<StoredStyles>({ styles: null, styleBackup: null }).then((data) => {
  saved = data.styles ?? []
  // A missing key means a new installation. An empty array also records an intentional last deletion.
  edits = data.styleBackup ?? {
    changed: Object.fromEntries(saved.map(({ id }) => [id, 'all' as const])),
    restore: data.styles === null,
  }
})

// Serialize changes to saved styles. Each tab renders in order at its own pace.
let pending = ready
const rendering = new Map<number, Promise<void>>()
// A failed removal can leave CSS in a live document after the site's last saved rule is gone.
const pendingCleanup = new Map<number, string>()

async function syncBackup() {
  const write = backup
  if (!write) return
  try {
    const stored = await write({ styles: saved, ...edits })
    const restored = edits.restore && stored.length > 0
    const clean = { changed: {}, restore: false }
    if (edits.restore || Object.keys(edits.changed).length) {
      await chrome.storage.local.set({ styles: restored ? stored : saved, styleBackup: clean })
      if (restored) {
        saved = stored
        for (const context of contexts.values()) context.id = crypto.randomUUID()
        void applyOpenTabs().catch(reportNavigationError)
      }
    }
    edits = clean
    backupStatus = undefined
  } catch (reason) {
    // Keep the browser copy and pending edits for the next successful connection.
    console.warn(reason)
    if (backup === write) backupStatus = 'failed'
  }
}

export function connectBackup(write: Backup) {
  backup = write
  if (backupStatus === 'failed') backupStatus = 'retrying'
  else if (edits.restore) backupStatus = 'loading'
  pending = pending.then(syncBackup)
  return pending
}

export function disconnectBackup() {
  backup = undefined
  backupStatus = undefined
}

export async function run<T>(tabId: number, operation: () => Promise<T>): Promise<T> {
  // Wait outside the shared queue. The user can switch away from a suspended tab.
  let previous: Promise<void>
  do {
    previous = pending
    await Promise.all([previous, rendering.get(tabId)])
  } while (previous !== pending || rendering.has(tabId))
  const result = previous.then(operation)
  pending = result.then(() => undefined, () => undefined)
  return result
}

function renderTab(tabId: number, operation: () => Promise<void>) {
  const task = Promise.all([pending, rendering.get(tabId)]).then(operation).catch(reportNavigationError)
  rendering.set(tabId, task)
  void task.then(() => {
    if (rendering.get(tabId) === task) rendering.delete(tabId)
  })
}

function matchesContext(context: Context, url: string) {
  const page = new URL(url)
  return context.draft ? matchesPage(context.draft, page) : new URL(context.url).origin === page.origin
}

export function view(tab?: Tab): StyleView | undefined {
  if (!tab?.url || tab.incognito || !/^https?:/.test(tab.url)) return
  const page = new URL(tab.url)
  const context = contexts.get(tab.id)
  return {
    origin: page.origin,
    backup: backupStatus,
    saved: siteStyles(saved, page).map((style) => ({ ...style, matchesPage: matchesPage(style, page) })),
    draft: context && matchesContext(context, tab.url) ? context.draft : undefined,
  }
}

function layer(style: Style) {
  return '/* RightHand ' + style.id + ' */\n' + style.css
}

function reportNavigationError(reason: unknown) {
  if (reason instanceof Error && reason.message === t('tabChanged')) return
  if (!/No (?:document|frame|tab)|Frame .*removed/i.test(String(reason))) console.warn(reason)
}

async function insert(target: DocumentTarget, style: Style) {
  const css = layer(style)
  await chrome.scripting.executeScript({ target, func: trackStyle, args: [css, true], injectImmediately: true })
  await chrome.scripting.insertCSS({ target, css, origin: 'USER' })
}

async function remove(target: DocumentTarget, css: string) {
  await chrome.scripting.removeCSS({ target, css, origin: 'USER' })
  await chrome.scripting.executeScript({ target, func: trackStyle, args: [css, false], injectImmediately: true })
    .catch(reportNavigationError)
}

// Chrome removes only exact CSS text. A tab may still have an older version after a failed update.
async function removeStale(target: DocumentTarget, layers: string[], active: Set<string>) {
  for (const css of layers) {
    if (css.startsWith('/* RightHand ') && !active.has(css)) await remove(target, css)
  }
}

chrome.runtime.onMessage.addListener((message, { tab, frameId, documentId }) => {
  if (message?.type !== 'restoredStyles' || !tab || tab.incognito || frameId !== 0 || !documentId) return
  renderTab(tab.id, async () => {
    const current = view(await chrome.tabs.get(tab.id))
    const active = new Set(current?.saved.filter((style) => style.enabled && style.matchesPage).map(layer))
    if (current?.draft?.visible) active.add(layer(current.draft))
    await removeStale({ tabId: tab.id, documentIds: [documentId] }, message.layers, active)
  })
})

export function forget(tabId: number) {
  pendingCleanup.delete(tabId)
  const context = contexts.get(tabId)
  contexts.delete(tabId)
  const draft = context?.draft
  if (context && draft?.visible) {
    // A concurrent save may have promoted the draft layer to a persistent one.
    renderTab(tabId, async () => {
      if (!saved.some((item) => item.id === draft.id)) await remove(context.target, layer(draft))
    })
  }
}

export function reset() {
  for (const id of contexts.keys()) forget(id)
}

async function styleDocument(tab: Tab, scope: 'page' | 'site' = 'page'): Promise<StyleDocument> {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: readStyleDocument, args: [new URL(tab.url!).origin],
    injectImmediately: true,
  })
  if (!frame?.result || !frame.documentId || (scope === 'page' && frame.result.url !== tab.url))
    throw Error(t('tabChanged'))
  return { ...frame.result, target: { tabId: tab.id, documentIds: [frame.documentId] } }
}

function bindDocument(target: DocumentTarget, url: string): Context {
  const previous = contexts.get(target.tabId)
  if (previous?.url === url && previous.target.documentIds[0] === target.documentIds[0]) return previous
  const draft = previous && matchesContext(previous, url) ? previous.draft : undefined
  const context = {
    id: crypto.randomUUID(), url, target,
    draft: draft && { ...draft, previewId: crypto.randomUUID() },
  }
  contexts.set(target.tabId, context)
  return context
}

const verified = new WeakSet<SavedStyle>()

// Reconcile even after a worker restart. Removing CSS that isn't present is a no-op.
async function applyStyles(tab: Tab, entries: SavedStyle[], document?: StyleDocument) {
  if (!tab.url || tab.incognito || !/^https?:/.test(tab.url)) return
  const address = new URL(tab.url)
  const styles = siteStyles(entries, address)
  const previous = contexts.get(tab.id)
  if (!document && !styles.length && !previous?.draft && pendingCleanup.get(tab.id) !== address.origin) return
  const { target, url, layers } = document ?? await styleDocument(tab, 'site')
  const page = new URL(url)
  const enabled: SavedStyle[] = []
  for (const style of styles) {
    if (!style.enabled || !matchesPage(style, page)) continue
    // Files can change outside the extension. Only inject CSS that round-trips through the same
    // isolated-world parser as a new theme. A malformed rule must not disable the other themes.
    if (!verified.has(style)) {
      const [frame] = await chrome.scripting.executeScript({
        target, func: prepareStyle, args: [url, style.css, 'saved'], injectImmediately: true,
      })
      if (!frame?.result) throw Error(t('tabChanged'))
      if (frame.result.css !== style.css) {
        console.warn(t('invalidStyle'))
        continue
      }
      verified.add(style)
    }
    enabled.push(style)
  }
  const active = new Set(enabled.map(layer))
  if (previous?.draft?.visible && matchesContext(previous, url)) active.add(layer(previous.draft))
  await removeStale(target, layers, active)
  pendingCleanup.delete(tab.id)
  for (const style of enabled) {
    await chrome.scripting.removeCSS({ target, css: layer(style), origin: 'USER' })
    await insert(target, style)
  }
  if (!previous?.draft || contexts.get(tab.id) !== previous || !matchesContext(previous, url)) return
  // The draft must win equal-specificity conflicts when another tab saves a style.
  const draft = previous.draft
  if (styles.some((style) => style.id === draft.id)) return
  const css = layer(draft)
  await chrome.scripting.removeCSS({ target, css, origin: 'USER' })
  if (contexts.get(tab.id) !== previous) return
  if (draft.visible) await insert(target, draft)
  if (contexts.get(tab.id) !== previous) return remove(target, css)
  bindDocument(target, url)
}

// A request may reach the worker before the tab's navigation event.
async function currentContext(tab: Tab) {
  const context = contexts.get(tab.id)
  if (!context?.draft) return context
  const document = await styleDocument(tab)
  if (context.url !== tab.url || context.target.documentIds[0] !== document.target.documentIds[0])
    await applyStyles(tab, saved, document)
  return contexts.get(tab.id)
}

export function navigation(tab: Tab, navigating: boolean) {
  if (tab.incognito || !tab.url || !/^https?:/.test(tab.url)) return forget(tab.id)
  const context = contexts.get(tab.id)
  if (context && !matchesContext(context, tab.url)) forget(tab.id)
  else if (navigating && !context?.draft) contexts.delete(tab.id)
  renderTab(tab.id, () => applyStyles(tab, saved))
}

export async function applyOpenTabs() {
  await ready
  const patterns = new Set(saved.filter((style) => style.enabled).map((style) => {
    const url = new URL(style.url)
    return url.protocol + '//' + url.hostname + '/*'
  }))
  if (!patterns.size) return
  const tabs = await chrome.tabs.query({ url: [...patterns], discarded: false })
  for (const tab of tabs) {
    if (!tab.incognito) renderTab(tab.id, () => applyStyles(tab, saved))
  }
}

async function store(tabId: number, next: SavedStyle[], page: URL, check: () => Promise<void>) {
  const { protocol, hostname, origin } = page
  const tabs = (await chrome.tabs.query({ url: protocol + '//' + hostname + '/*' }))
    .filter((tab) => tab.id !== tabId && !tab.incognito && tab.url && new URL(tab.url).origin === origin)
  async function update(id: number, entries: SavedStyle[]) {
    const current = await chrome.tabs.get(id)
    if (!current.url || current.incognito || new URL(current.url).origin !== origin) return
    pendingCleanup.set(id, origin)
    await applyStyles(current, entries, await styleDocument(current, 'site'))
  }
  await check()
  const changes = { ...edits, changed: trackChanges(saved, next, edits.changed) }
  try {
    await update(tabId, next)
    await check()
    await chrome.storage.local.set({ styles: next, styleBackup: changes })
  } catch (error) {
    await update(tabId, saved).catch(reportNavigationError)
    throw error
  }
  saved = next
  edits = changes
  await syncBackup()
  for (const context of contexts.values()) {
    if (new URL(context.url).origin === origin) context.id = crypto.randomUUID()
  }
  // A suspended background page must not delay the active tab or roll back a committed change.
  for (const tab of tabs) renderTab(tab.id, () => update(tab.id, saved))
}

async function checkContext(context: Context, checkTab: () => Promise<void>) {
  await checkTab()
  if (contexts.get(context.target.tabId) !== context) throw Error(t('styleExpired'))
}

async function setDraft(context: Context, next: Preview | undefined, checkTab: () => Promise<void>) {
  const old = context.draft
  await checkContext(context, checkTab)
  if (next?.visible) await insert(context.target, next)
  let removed = false
  try {
    await checkContext(context, checkTab)
    if (old?.visible) {
      await remove(context.target, layer(old))
      removed = true
      await checkContext(context, checkTab)
    }
    context.draft = next
    if (old?.id !== next?.id) context.id = crypto.randomUUID()
  } catch (error) {
    if (next?.visible) await remove(context.target, layer(next)).catch(reportNavigationError)
    if (removed && old && contexts.get(context.target.tabId) === context) {
      await insert(context.target, old).catch(reportNavigationError)
      if (contexts.get(context.target.tabId) !== context) await remove(context.target, layer(old)).catch(reportNavigationError)
    }
    throw error
  }
}

function describe(style: SavedStyle, page: URL) {
  const { id, name, url, scope, enabled } = style
  return { id, name, url, scope, enabled, matchesPage: matchesPage(style, page) }
}

function getStyle(page: URL, id: string | undefined) {
  const style = siteStyles(saved, page).find((item) => item.id === id)
  if (!style) throw Error(t('styleNotFound'))
  return style
}

async function prepare(context: Context, css: string, mode: 'preview' | 'saved') {
  const [frame] = await chrome.scripting.executeScript({
    target: context.target, func: prepareStyle, args: [context.url, css, mode],
  })
  const prepared = frame?.result
  if (!prepared) throw Error(t('tabChanged'))
  if (prepared.error) throw Error(t(prepared.error))
  return prepared
}

async function writeStyle(context: Context, request: StyleWrite, checkTab: () => Promise<void>) {
  const page = new URL(context.url)
  if (request.action === 'style.delete') {
    const current = getStyle(page, request.styleId)
    await store(context.target.tabId, saved.filter((item) => item !== current), page, () => checkContext(context, checkTab))
    return { status: 'deleted', contextId: context.id, id: current.id }
  }
  const current = request.action === 'style.update' ? getStyle(page, request.styleId) : undefined
  const name = request.name?.trim() ?? current?.name
  if (!name || name.length > 64 || (request.enabled !== undefined && typeof request.enabled !== 'boolean'))
    throw Error(t('invalidStyle'))
  if (request.action === 'style.merge') {
    const result = mergeStyles(saved, page, request.styleIds, name, request.enabled, request.scope)
    if (result.error) throw Error(t(result.error))
    return saveStyle(context, result.next, result.style, checkTab)
  }
  const { scope } = request
  if (request.name === undefined && request.css === undefined && request.enabled === undefined && !scope)
    throw Error(t('styleEmptyUpdate'))
  const css = request.css !== undefined ? (await prepare(context, request.css, 'saved')).css : current?.css
  if (!css) throw Error(t('invalidStyle'))
  const style = current
    ? {
        ...current, name, css, enabled: request.enabled ?? current.enabled,
        ...(scope ? styleScope(context.url, scope) : {}),
      }
    : { ...createStyle(context.url, name, css, scope), enabled: request.enabled ?? true }
  const next = current ? saved.map((item) => item === current ? style : item) : [...saved, style]
  return saveStyle(context, next, style, checkTab)
}

async function storeStyle(tabId: number, next: SavedStyle[], style: SavedStyle, check: () => Promise<void>) {
  if (next.some((item) => item !== style && item.scope === style.scope && item.url === style.url && item.css === style.css))
    throw Error(t('styleDuplicate'))
  await store(tabId, next, new URL(style.url), check)
}

async function saveStyle(context: Context, next: SavedStyle[], style: SavedStyle, checkTab: () => Promise<void>) {
  await storeStyle(context.target.tabId, next, style, () => checkContext(context, checkTab))
  return { status: 'saved', contextId: context.id, style: describe(style, new URL(context.url)) }
}

async function saveDraft(context: Context, draft: Preview, checkTab: () => Promise<void>, scope = draft.scope) {
  // Keep the layer ID so saving never leaves a second copy to remove after committing.
  const { id, name, css } = draft
  const style = { id, name, css, enabled: true, ...styleScope(context.url, scope) }
  const result = await saveStyle(context, [...saved, style], style, checkTab)
  context.draft = undefined
  return result
}

export async function execute(
  tab: Tab, request: Request, selected: string[], checkTab: () => Promise<void>,
) {
  if ('scope' in request && request.scope !== undefined && request.scope !== 'site' && request.scope !== 'page')
    throw Error(t('invalidStyle'))
  await checkTab()
  let context = await currentContext(tab)
  await checkTab()
  const page = new URL(tab.url!)
  if (request.action === 'style.list' || request.action === 'style.get') {
    const { target } = await styleDocument(tab)
    await checkTab()
    context = bindDocument(target, tab.url!)
    if (request.action === 'style.list') {
      const styles = siteStyles(saved, page).map((style) => describe(style, page))
      return { contextId: context.id, origin: page.origin, styles }
    }
    const style = getStyle(page, request.target)
    return { contextId: context.id, style: { ...describe(style, page), css: style.css } }
  }
  if (request.action === 'style.inspect') {
    const selectors = request.target ? [request.target] : selected.length ? selected : ['body']
    const [frame] = await chrome.scripting.executeScript({
      target: context?.draft ? context.target : { tabId: tab.id }, func: inspectStyles, args: [tab.url!, selectors],
    })
    await checkTab()
    if (!frame?.result || !frame.documentId) throw Error(t('tabChanged'))
    context = bindDocument({ tabId: tab.id, documentIds: [frame.documentId] }, tab.url!)
    const draft = context.draft
    return {
      contextId: context.id, ...frame.result,
      preview: draft && {
        previewId: draft.previewId, name: draft.name, css: draft.css, visible: draft.visible,
        scope: draft.scope, url: draft.url,
      },
      saved: siteStyles(saved, page).map((style) => describe(style, page)),
    }
  }
  if (!context || context.url !== tab.url) throw Error(t('styleExpired'))
  if (request.action === 'style.create' || request.action === 'style.update' ||
      request.action === 'style.delete' || request.action === 'style.merge') {
    if (request.contextId !== context.id) throw Error(t('styleExpired'))
    return writeStyle(context, request, checkTab)
  }
  if (request.action === 'style.preview') {
    if (request.target !== context.id) throw Error(t('styleExpired'))
    const name = request.name?.trim()
    if (!name || name.length > 64 || !request.input) throw Error(t('invalidStyle'))
    const prepared = await prepare(context, request.input, 'preview')
    const scope = request.scope ?? context.draft?.scope
    const draft = { ...createDraft(context.url, name, prepared.css, scope), previewId: crypto.randomUUID() }
    await setDraft(context, draft, checkTab)
    return {
      contextId: context.id, previewId: draft.previewId, scope: draft.scope, url: draft.url, matchesPerRule: prepared.counts,
      status: 'preview', message: 'The user can compare, save or cancel in RightHand.',
    }
  }
  if (context.draft?.previewId !== request.target || !context.draft) throw Error(t('styleExpired'))
  if (request.action === 'style.save') return saveDraft(context, context.draft, checkTab, request.scope)
  await setDraft(context, undefined, checkTab)
  return { status: 'discarded' }
}

export async function change(
  tab: Tab, id: string, change: StyleChange, checkTab: () => Promise<void>,
  link: (css: string) => Promise<string>,
) {
  await checkTab()
  const context = await currentContext(tab)
  if (!tab.url || tab.incognito || !/^https?:/.test(tab.url)) throw Error(t('openPage'))
  const page = new URL(tab.url)
  const entry = siteStyles(saved, page).find((style) => style.id === id)
  const draft = context?.draft?.id === id && matchesContext(context, tab.url) ? context.draft : undefined
  if (change.action === 'applySite') {
    if (!entry || entry.scope === 'site') throw Error(t('styleExpired'))
    const style = { ...entry, ...styleScope(tab.url) }
    return storeStyle(tab.id, saved.map((item) => item === entry ? style : item), style, checkTab)
  }
  if (change.action === 'toggle' || change.action === 'remove') {
    if (!entry || draft) throw Error(t('styleExpired'))
    const next = change.action === 'toggle'
      ? saved.map((item) => item === entry ? { ...item, enabled: change.enabled } : item)
      : saved.filter((item) => item !== entry)
    await store(tab.id, next, page, checkTab)
    return
  }
  if (change.action === 'stylus') {
    const style = draft ?? entry
    if (!style) throw Error(t('styleExpired'))
    const address = await link(userCss(style))
    if (draft && context) await checkContext(context, checkTab)
    else await checkTab()
    await chrome.tabs.create({ windowId: tab.windowId, url: address, active: true })
    // Opening the installer does not confirm that the user installed the style.
    if (draft) forget(tab.id)
    return
  }
  if (!context || !draft) throw Error(t('styleExpired'))
  if (change.action === 'discard') return setDraft(context, undefined, checkTab)
  if (change.action === 'compare') {
    if (draft.visible !== change.visible) await setDraft(context, { ...draft, visible: change.visible }, checkTab)
    return
  }
  if (!draft.visible) throw Error(t('styleExpired'))
  await saveDraft(context, draft, checkTab)
}
