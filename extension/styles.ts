import { browser as chrome, type Tab } from './api.js'
import { t } from './i18n.js'
import { inspectStyles, prepareStyle, trackStyle } from './style-page.js'
import {
  createDraft, matchesPage, userCss,
  type Draft, type SavedStyle, type Style, type StyleChange, type StyleView,
} from './style-model.js'
import type { Request } from '../protocol.js'

type DocumentTarget = { tabId: number; documentIds: string[] }
// The CSS layer and panel stay mounted across pages. MCP handles belong to one document.
type Preview = Draft & { previewId: string }
type Context = {
  id: string
  url: string
  target: DocumentTarget
  draft?: Preview
}
const contexts = new Map<number, Context>()
let saved: SavedStyle[] = []
export const ready = chrome.storage.local.get({ styles: [] as SavedStyle[] }).then((data) => {
  saved = data.styles
})

// MCP requests, panel clicks and navigation events can overlap.
let pending = Promise.resolve()
export function run<T>(operation: () => Promise<T>) {
  const result = pending.then(() => ready).then(operation)
  pending = result.then(() => undefined, () => undefined)
  return result
}

function sameSite(context: Context, url: string) {
  return new URL(context.url).origin === new URL(url).origin
}

export function view(tab?: Tab): StyleView | undefined {
  if (!tab?.url || tab.incognito || !/^https?:/.test(tab.url)) return
  const page = new URL(tab.url)
  const context = contexts.get(tab.id)
  return {
    saved: saved.filter((style) => matchesPage(style, page)),
    draft: context && sameSite(context, tab.url) ? context.draft : undefined,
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

async function remove(target: DocumentTarget | { tabId: number }, css: string) {
  await chrome.scripting.removeCSS({ target, css, origin: 'USER' })
  await chrome.scripting.executeScript({ target, func: trackStyle, args: [css, false], injectImmediately: true })
    .catch(reportNavigationError)
}

chrome.runtime.onMessage.addListener((message, { tab, frameId, documentId }) => {
  if (message?.type !== 'restoredStyles' || !tab || tab.incognito || frameId !== 0 || !documentId) return
  void run(async () => {
    const current = view(await chrome.tabs.get(tab.id))
    const active = new Set(current?.saved.filter((style) => style.enabled).map(layer))
    if (current?.draft?.visible) active.add(layer(current.draft))
    for (const css of message.layers) {
      if (css.startsWith('/* RightHand ') && !active.has(css))
        await remove({ tabId: tab.id, documentIds: [documentId] }, css)
    }
  }).catch(reportNavigationError)
})

export function forget(tabId: number) {
  const context = contexts.get(tabId)
  contexts.delete(tabId)
  if (context?.draft?.visible) void remove(context.target, layer(context.draft)).catch(reportNavigationError)
}

export function reset() {
  for (const id of contexts.keys()) forget(id)
}

async function documentTarget(tab: Tab) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: (url: string) => location.href === url, args: [tab.url!],
    injectImmediately: true,
  })
  if (!frame?.result || !frame.documentId) throw Error(t('tabChanged'))
  return { tabId: tab.id, documentIds: [frame.documentId] }
}

function bindDocument(target: DocumentTarget, url: string): Context {
  const previous = contexts.get(target.tabId)
  if (previous?.url === url && previous.target.documentIds[0] === target.documentIds[0]) return previous
  const draft = previous && sameSite(previous, url) ? previous.draft : undefined
  const context = {
    id: crypto.randomUUID(), url, target,
    draft: draft && { ...draft, previewId: crypto.randomUUID() },
  }
  contexts.set(target.tabId, context)
  return context
}

// Reconcile even after a worker restart. Removing CSS that isn't present is a no-op.
async function applyStyles(tab: Tab, entries: SavedStyle[], document?: DocumentTarget) {
  if (!tab.url || tab.incognito || !/^https?:/.test(tab.url)) return
  const page = new URL(tab.url)
  const styles = entries.filter((item) => new URL(item.url).origin === page.origin)
  const previous = contexts.get(tab.id)
  if (!styles.length && !previous?.draft) return
  const target = document ?? await documentTarget(tab)
  for (const style of styles) {
    if (style.enabled && matchesPage(style, page)) {
      await chrome.scripting.removeCSS({ target, css: layer(style), origin: 'USER' })
      await insert(target, style)
    } else await remove(target, layer(style))
  }
  if (!previous?.draft || contexts.get(tab.id) !== previous || !sameSite(previous, tab.url)) return
  // The draft must win equal-specificity conflicts when another tab saves a style.
  const draft = previous.draft
  if (styles.length || previous.target.documentIds[0] !== target.documentIds[0]) {
    const css = layer(draft)
    await chrome.scripting.removeCSS({ target, css, origin: 'USER' })
    if (contexts.get(tab.id) !== previous) return
    if (draft.visible) await insert(target, draft)
    if (contexts.get(tab.id) !== previous) return remove(target, css)
  }
  bindDocument(target, tab.url)
}

// A request may reach the worker before the tab's navigation event.
async function currentContext(tab: Tab) {
  const context = contexts.get(tab.id)
  if (!context?.draft) return context
  const target = await documentTarget(tab)
  if (context.url !== tab.url || context.target.documentIds[0] !== target.documentIds[0])
    await applyStyles(tab, saved, target)
  return contexts.get(tab.id)
}

export function navigation(tab: Tab, navigating: boolean) {
  if (tab.incognito || !tab.url || !/^https?:/.test(tab.url)) return forget(tab.id)
  const context = contexts.get(tab.id)
  if (context && (!sameSite(context, tab.url) || (navigating && !context.draft))) forget(tab.id)
  void run(() => applyStyles(tab, saved)).catch(reportNavigationError)
}

async function store(next: SavedStyle[], changed: SavedStyle, check: () => Promise<void>) {
  const { protocol, hostname, origin } = new URL(changed.url)
  const tabs = (await chrome.tabs.query({ url: protocol + '//' + hostname + '/*' }))
    .filter((tab) => !tab.incognito && tab.url && new URL(tab.url).origin === origin)
  async function update(entries: SavedStyle[]) {
    const enabled = entries.some((item) => item.id === changed.id && item.enabled)
    const results = await Promise.allSettled(tabs.map(async (tab) => {
      // Removal uses the unique layer ID even if the SPA changed its path after the query.
      if (!enabled) return remove({ tabId: tab.id }, layer(changed))
      if (matchesPage(changed, new URL(tab.url!))) await applyStyles(tab, entries)
    }))
    for (const result of results) {
      if (result.status === 'rejected' && result.reason.message !== t('tabChanged') &&
          !/No (?:document|frame|tab)|Frame .*removed/i.test(String(result.reason))) throw result.reason
    }
  }
  await check()
  try {
    await update(next)
    await check()
    await chrome.storage.local.set({ styles: next })
    saved = next
  } catch (error) {
    await update(saved).catch(console.error)
    throw error
  }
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

export async function execute(
  tab: Tab, request: Request, selected: string[], checkTab: () => Promise<void>,
) {
  await checkTab()
  let context = await currentContext(tab)
  await checkTab()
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
      preview: draft && { previewId: draft.previewId, name: draft.name, css: draft.css, visible: draft.visible },
      saved: view(tab)?.saved.map(({ name, enabled }) => ({ name, enabled })),
    }
  }
  if (!context || context.url !== tab.url) throw Error(t('styleExpired'))
  if (request.action === 'style.preview') {
    if (request.target !== context.id) throw Error(t('styleExpired'))
    const name = request.name?.trim()
    if (!name || name.length > 64 || !request.input) throw Error(t('invalidStyle'))
    const [frame] = await chrome.scripting.executeScript({
      target: context.target, func: prepareStyle, args: [context.url, request.input],
    })
    const prepared = frame?.result
    if (!prepared) throw Error(t('tabChanged'))
    if (prepared.error) throw Error(t(prepared.error))
    const draft = { ...createDraft(context.url, name, prepared.css), previewId: crypto.randomUUID() }
    await setDraft(context, draft, checkTab)
    return {
      contextId: context.id, previewId: draft.previewId, matchesPerRule: prepared.counts,
      status: 'preview', message: 'The user can compare, save or cancel in RightHand.',
    }
  }
  if (context.draft?.previewId !== request.target || !context.draft) throw Error(t('styleExpired'))
  if (request.action === 'style.save') {
    context.draft.requested = crypto.randomUUID()
    return { status: 'awaiting_user', message: 'Ask the user to select After and click Save in RightHand to apply this style site-wide.' }
  }
  await setDraft(context, undefined, checkTab)
  return { status: 'discarded' }
}

export async function change(
  tab: Tab, id: string, change: StyleChange, checkTab: () => Promise<void>,
  link: (css: string) => Promise<string>,
) {
  await checkTab()
  const context = await currentContext(tab)
  const current = view(tab)
  if (!current) throw Error(t('openPage'))
  const entry = current.saved.find((style) => style.id === id)
  const draft = current.draft?.id === id ? context?.draft : undefined
  if (change.action === 'toggle' || change.action === 'remove') {
    if (!entry || draft) throw Error(t('styleExpired'))
    const next = change.action === 'toggle'
      ? saved.map((item) => item === entry ? { ...item, enabled: change.enabled } : item)
      : saved.filter((item) => item !== entry)
    await store(next, entry, checkTab)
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
  const { name, css, scope, url } = draft
  await checkContext(context, checkTab)
  if (saved.some((item) => item.css === css && item.scope === scope && item.url === url))
    throw Error(t('styleDuplicate'))
  if (!draft.visible) throw Error(t('styleExpired'))
  const style = { id: crypto.randomUUID(), name, css, scope, url, enabled: true }
  await store([...saved, style], style, () => checkContext(context, checkTab))
  forget(tab.id)
}
