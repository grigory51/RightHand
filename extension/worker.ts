import {
  browser as chrome,
  type Port,
  type Attachment,
  type UI,
  type View,
  type Tab,
  type Settings,
} from './api.js'
import { page, pageMessages, finishPicker } from './page.js'
import { setBrowserLanguage, t } from './i18n.js'
import * as devtools from './devtools.js'
import type { Request, Response, Client, Server } from '../protocol.js'

const panels = new Set<Port<UI, View>>()
let host: Port<Server, Client> | undefined
let session: Extract<Server, { type: 'started' }> | undefined
let agents: Extract<Server, { type: 'agents' }> | undefined
let history = ''
let tab: Tab | undefined
let revision = 0
let picking: { tabId: number } | undefined
let toolError = ''
let context: Attachment[] = []
let permission: Extract<View, { type: 'view' }>['permission']
let decide: ((ok: boolean) => void) | undefined
let settings: Settings = {
  tabs: false,
  screenshots: false,
  popup: false,
  confirmations: { click: true, web_call: true },
}
function view(): View {
  return {
    type: 'view',
    settings,
    title: tab?.title || tab?.url || '',
    favIconUrl: tab?.favIconUrl,
    context,
    picking: picking !== undefined,
    permission,
    toolError,
  }
}
function broadcast(message: View) {
  for (const panel of panels) panel.postMessage(message)
}
function error(reason: unknown) {
  broadcast({ type: 'error', error: String(reason) })
}
function cancelPicker() {
  if (!picking) return
  const target = picking
  picking = undefined
  void chrome.scripting.executeScript({ target, func: finishPicker, args: [false] }).catch(console.error)
}
function bind(next?: Tab) {
  if (next?.incognito) throw Error(t('incognito'))
  if (tab?.id !== next?.id || tab?.url !== next?.url) {
    cancelPicker()
    revision++
    toolError = ''
    context = []
    decide?.(false)
    void devtools.revoke()
  }
  tab = next
  broadcast(view())
}
let latestQuery: Promise<Tab[]>
async function refreshTab() {
  latestQuery = chrome.tabs.query({ active: true, lastFocusedWindow: true })
  let query: Promise<Tab[]>
  let current: Tab | undefined
  do {
    query = latestQuery
    current = (await query)[0]
  } while (query !== latestQuery)
  const next = current?.incognito ? undefined : current
  if (
    tab?.id !== next?.id ||
    tab?.url !== next?.url ||
    tab?.title !== next?.title ||
    tab?.favIconUrl !== next?.favIconUrl
  )
    bind(next)
}
function followActiveTab() {
  if (session || panels.size) void refreshTab().catch(error)
}
function confirmAccess(text: string): Promise<void> {
  if (decide || !panels.size) throw Error(t('openToConfirm'))
  return new Promise((resolve, reject) => {
    permission = { id: crypto.randomUUID(), text }
    const timer = setTimeout(() => decide?.(false), 40000)
    decide = (ok) => {
      clearTimeout(timer)
      decide = undefined
      permission = undefined
      broadcast(view())
      if (ok) resolve()
      else reject(Error(t('permissionDenied')))
    }
    broadcast(view())
  })
}
async function execute(request: Request | { action: 'pick' }): Promise<Response> {
  await refreshTab()
  const current = tab
  const originalRevision = revision
  async function checkTab() {
    await refreshTab()
    if (revision !== originalRevision) throw Error(t('tabChanged'))
  }
  if (!current) throw Error(t('openTab'))
  if (!current.url) throw Error(t('noUrl'))
  if (!/^https?:/.test(current.url)) throw Error(t('openPage'))
  const tabId = current.id
  const target = { tabId }
  const action = request.action
  switch (action) {
    case 'selection':
      return { text: context.length ? JSON.stringify(context) : t('emptySelection') }
    case 'tabs':
    case 'focus': {
      if (!settings.tabs) throw Error(t('tabsDisabled'))
      const list = (await chrome.tabs.query({ windowId: current.windowId })).filter(
        (t) => !t.incognito && /^https?:/.test(t.url ?? ''),
      )
      if (!settings.tabs || tab?.id !== tabId) throw Error(t('tabsDisabled'))
      if (action === 'tabs')
        return { text: JSON.stringify(list.map((t) => ({ id: t.id, title: t.title }))) }
      const found = list.find((t) => t.id === Number(request.target))
      if (!found || !settings.tabs) throw Error(t('tabUnavailable'))
      await chrome.tabs.update(found.id, { active: true })
      await refreshTab()
      return { text: 'OK' }
    }
    case 'screenshot': {
      if (!settings.screenshots) throw Error(t('allowScreenshots'))
      const data = await chrome.tabs.captureVisibleTab(current.windowId, { format: 'jpeg', quality: 65 })
      await checkTab()
      if (!settings.screenshots) throw Error(t('screenshotsRevoked'))
      return { image: data.split(',')[1] }
    }
    case 'console':
    case 'network':
    case 'evaluate': {
      if (!devtools.allowed(tabId)) {
        const original = session
        if (!original) throw Error(t('sessionEnded'))
        await confirmAccess(t('allowDevtools', { site: new URL(current.url!).host }))
        await checkTab()
        await devtools.enable(
          tabId,
          (url) => session === original && revision === originalRevision && current.url === url,
        )
      }
      const text = await devtools.inspect(tabId, action, request.target)
      await checkTab()
      return { text }
    }
    case 'navigate': {
      const url = new URL(request.target ?? '')
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        throw Error(t('invalidUrl'))
      await chrome.tabs.update(tabId, { url: url.href })
      return { text: 'OK' }
    }
    case 'click':
    case 'web_call':
      if (settings.confirmations[action] !== false)
        await confirmAccess(
          t(action === 'click' ? 'clickPrompt' : 'webPrompt', {
            target: (request.target ?? '').slice(0, 200),
            site: new URL(current.url!).host,
          }) + (request.input ? ' ' + request.input : ''),
        )
      await checkTab()
  }
  if (action === 'pick' && picking) return {}
  const pending = chrome.scripting.executeScript({
    target,
    func: page,
    args: [request, pageMessages()],
    world: action.startsWith('web_') ? 'MAIN' : 'ISOLATED',
  })
  if (action === 'pick') {
    picking = target
    broadcast(view())
    try {
      const [output] = await pending
      if (picking !== target || !output?.result) return {}
      if (output.result.startsWith('ERROR: ')) throw Error(output.result.slice(7))
      const picked: Attachment[] = JSON.parse(output.result)
      for (const element of picked) {
        if (!context.some((item) => item.selector === element.selector)) context.push(element)
      }
    } finally {
      if (picking === target) {
        picking = undefined
        broadcast(view())
      }
    }
    return {}
  }
  const [output] = await pending
  if (action === 'read' || action === 'web_tools') await checkTab()
  const text = output?.result
  if (typeof text !== 'string') throw Error(t('pageUnavailable'))
  if (text.startsWith('ERROR: ')) throw Error(text.slice(7))
  return { text: text.slice(0, 100000) }
}
function connect() {
  if (host) return
  let port: Port<Server, Client>
  try {
    port = chrome.runtime.connectNative('dev.righthand.host')
  } catch (reason) {
    broadcast({ type: 'hostDisconnected', reason: String(reason) })
    return
  }
  host = port
  const timeout = setTimeout(() => {
    if (host !== port) return
    disconnected(t('hostTimeout'))
    port.disconnect()
  }, 10000)
  function disconnected(reason?: string) {
    clearTimeout(timeout)
    if (host !== port) return
    host = undefined
    if (agents || session) {
      agents = undefined
      session = undefined
      toolError = ''
      cancelPicker()
      context = []
      broadcast(view())
      history = ''
      decide?.(false)
      void devtools.revoke()
    }
    broadcast({ type: 'hostDisconnected', reason: reason || t('connectionLost') })
  }
  port.onDisconnect.addListener(() => disconnected(chrome.runtime.lastError?.message))
  port.onMessage.addListener((message) => {
    if (host !== port) return
    switch (message.type) {
      case 'startError':
        error(t(message.reason))
        return
      case 'agents':
        clearTimeout(timeout)
        agents = message
        break
      case 'started':
        session = message
        history = ''
        break
      case 'exit':
        cancelPicker()
        session = undefined
        history = ''
        context = []
        broadcast(view())
        decide?.(false)
        void devtools.revoke()
        break
      case 'data':
        history = (history + message.data).slice(-200000)
        break
      case 'tool':
        void execute(message.request)
          .catch((reason): Response => ({ error: String(reason) }))
          .then((result) => {
            if (new TextEncoder().encode(JSON.stringify(result)).length > 6000000)
              result = { error: t('tooLarge') }
            if (host !== port) return
            if (['read', 'screenshot'].includes(message.request.action) && (result.error || toolError)) {
              toolError = result.error ?? ''
              broadcast(view())
            }
            port.postMessage({ type: 'result', id: message.id, result })
          })
        return
    }
    broadcast(message)
  })
}
async function configure() {
  const popup = settings.popup || !chrome.sidePanel?.open
  if (chrome.sidePanel?.setPanelBehavior)
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !popup })
  await chrome.action.setPopup({ popup: popup ? 'panel.html?popup' : '' })
}
const ready = chrome.storage.local.get(settings).then((value) => {
  settings = { ...value, confirmations: { ...settings.confirmations, ...value.confirmations } }
  return configure()
})
let saving = ready
async function handle(message: UI) {
  switch (message.type) {
    case 'settings':
      saving = saving
        .then(async () => {
          const { change } = message
          const next = {
            ...settings,
            ...change,
            confirmations: { ...settings.confirmations, ...change.confirmations },
          }
          await chrome.storage.local.set(next)
          settings = next
          if (change.popup !== undefined) await configure()
          broadcast(view())
        })
        .catch(error)
      await saving
      return
    case 'clear':
      if (message.index === undefined) context = []
      else context.splice(message.index, 1)
      broadcast(view())
      return
    case 'allow':
    case 'deny':
      if (permission?.id === message.id) decide?.(message.type === 'allow')
      return
    case 'pick':
      await execute({ action: 'pick' })
      return
    case 'finishPick':
      if (picking)
        await chrome.scripting.executeScript({
          target: picking,
          func: finishPicker,
          args: [message.save],
        })
      return
    case 'retry':
      if (!session && (!host || agents)) {
        host?.disconnect()
        host = undefined
        agents = undefined
        connect()
      }
      return
    case 'result':
      return
    case 'start':
      await refreshTab()
      break
  }
  if (!host) throw Error(t('noHost'))
  host.postMessage(message)
}
chrome.runtime.onConnect.addListener((panel) => {
  if (panel.name !== 'panel' || !panel.sender?.url?.startsWith(chrome.runtime.getURL('panel.html')))
    return
  setBrowserLanguage()
  panels.add(panel)
  panel.onDisconnect.addListener(() => {
    panels.delete(panel)
    if (!panels.size) decide?.(false)
  })
  panel.onMessage.addListener((message) => void handle(message).catch(error))
  void ready
    .then(async () => {
      await refreshTab()
      if (!panels.has(panel)) return
      panel.postMessage(view())
      if (agents) panel.postMessage(agents)
      if (session) {
        panel.postMessage(session)
        panel.postMessage({ type: 'replay', data: history })
      }
      connect()
    })
    .catch(error)
})
chrome.tabs.onActivated.addListener(followActiveTab)
chrome.windows.onFocusChanged.addListener(followActiveTab)
chrome.tabs.onRemoved.addListener((id) => {
  if (tab?.id === id) {
    bind()
    followActiveTab()
  }
})
chrome.tabs.onUpdated.addListener((id, change, next) => {
  if (
    id === tab?.id &&
    next.active &&
    (change.url || change.title || change.status || 'favIconUrl' in change)
  )
    bind(next)
})
chrome.runtime.onInstalled.addListener(() => {
  setBrowserLanguage()
  chrome.contextMenus.create({
    id: 'ask',
    title: t('ask'),
    contexts: ['selection'],
    documentUrlPatterns: ['https://*/*', 'http://*/*'],
  })
})
chrome.contextMenus.onClicked.addListener((info, current) => {
  if (info.menuItemId !== 'ask' || current.incognito) return
  bind(current)
  const label = info.selectionText?.slice(0, 8000)
  if (label && !context.some((item) => !item.selector && item.label === label)) context.push({ label })
  broadcast(view())
  void chrome.sidePanel?.open({ windowId: current.windowId }).catch(error)
})
