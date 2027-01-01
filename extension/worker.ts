import {
  browser as chrome,
  type Port,
  type Attachment,
  type HostUpdate,
  type UI,
  type View,
  type Tab,
  type Settings,
  type SessionFolders,
  type WebMcpPort,
  type WebMcpSummary,
  type WebMcpTool,
} from './api.js'
import { page, pageMessages, finishPicker, previewWebMcp, relayWebMcp } from './page.js'
import { setBrowserLanguage, t } from './i18n.js'
import { TerminalSession } from './terminal-session.js'
import * as devtools from './devtools.js'
import * as styles from './styles.js'
import type { SavedStyle } from '../style.js'
import type { Request, Response, Client, Server, StyleBackup } from '../protocol.js'

type WebMcpPreview = { channel: WebMcpPort['name']; port?: WebMcpPort; summary?: WebMcpSummary }
const panels = new Set<Port<UI, View>>()
const sessionLists = new Map<Port<UI, View>, string>()
const nativeHostName = 'dev.righthand.host'
let host: Port<Server, Client> | undefined
let starting = false
let cancelHostCheck: (() => void) | undefined
let hostUpdate: HostUpdate | undefined
let session: TerminalSession | undefined
let sessionFolders: SessionFolders = {}
let agents: Extract<Server, { type: 'agents' }> | undefined
let styleLink: { id: string; finish: (url?: string, error?: string) => void } | undefined
let styleTransfer: { id: string; received: SavedStyle[]; finish: (success: boolean) => void } | undefined
let tab: Tab | undefined
let revision = 0
let webMcp: WebMcpPreview | undefined
let picking: { tabId: number } | undefined
let toolError: Extract<View, { type: 'view' }>['toolError']
const selections = new Map<number, { url?: string; items: Attachment[] }>()
let permission: Extract<View, { type: 'view' }>['permission']
let decide: ((ok: boolean) => void) | undefined
let settings: Settings = {
  tabs: false,
  screenshots: false,
  popup: false,
  confirmations: { click: true, web_call: true },
}
function selection(current?: Tab): Attachment[] {
  if (!current) return []
  const saved = selections.get(current.id)
  return saved && saved.url === current.url ? saved.items : []
}
function addSelection(current: Tab, picked: Attachment[]) {
  const items = selection(current)
  for (const element of picked) {
    const duplicate = items.some((item) =>
      element.selector ? item.selector === element.selector : !item.selector && item.label === element.label,
    )
    if (!duplicate) items.push(element)
  }
  if (items.length) selections.set(current.id, { url: current.url, items })
}
function view(): View {
  return {
    type: 'view',
    settings,
    sessionFolders,
    title: tab?.title || tab?.url || '',
    favIconUrl: tab?.favIconUrl,
    revision,
    context: selection(tab),
    webMcp: webMcp?.summary,
    hostUpdate,
    styles: styles.view(tab),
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
function clearWebMcp() {
  const previous = webMcp
  webMcp = undefined
  previous?.port?.disconnect()
}
function updateWebMcp(preview: WebMcpPreview, data: unknown) {
  if (preview !== webMcp || !Array.isArray(data)) return
  // Even the projection returned by a MAIN script is controlled by the page.
  const unique = new Map<string, WebMcpTool | undefined>()
  for (const item of data) {
    const name = item?.name
    if (typeof name !== 'string' || name.length > 200 || !name.trim()) continue
    // The agent can only call a tool if its name identifies a single entry.
    if (unique.has(name)) unique.set(name, undefined)
    else unique.set(name, {
      name,
      description: typeof item.description === 'string' ? item.description.slice(0, 300) : undefined,
    })
  }
  const tools: WebMcpTool[] = []
  let count = 0
  for (const tool of unique.values()) {
    if (!tool) continue
    count++
    if (tools.length < 100) tools.push(tool)
  }
  if (!count && !preview.summary) return
  preview.summary = count ? { count, tools } : undefined
  broadcast(view())
}
async function detectWebMcp() {
  if (!panels.size || webMcp || tab?.status === 'loading' || !tab?.url || !/^https?:/.test(tab.url)) return
  const preview: WebMcpPreview = { channel: `webmcp:${crypto.randomUUID()}` }
  webMcp = preview
  const target = { tabId: tab.id }
  try {
    const [native] = await chrome.scripting.executeScript({
      target, func: previewWebMcp, args: [{ channel: preview.channel }],
    })
    if (preview !== webMcp || native?.result === 'watching') return
    // Page-provided implementations are only visible in the main world.
    let tools = native?.result ?? (await chrome.scripting.executeScript({
      target, func: previewWebMcp, args: [], world: 'MAIN',
    }))[0]?.result
    if (preview === webMcp && tools === 'relay') {
      const event = crypto.randomUUID()
      await chrome.scripting.executeScript({ target, func: relayWebMcp, args: [preview.channel, event] })
      if (preview !== webMcp) return
      tools = (await chrome.scripting.executeScript({
        target, func: previewWebMcp, args: [{ event }], world: 'MAIN',
      }))[0]?.result
    }
    updateWebMcp(preview, tools)
  } catch {
    // Restricted pages and documents replaced during injection have no preview.
    if (preview === webMcp) clearWebMcp()
  }
}
function bind(next?: Tab, loading = false) {
  if (next?.incognito) throw Error(t('incognito'))
  const previous = tab
  tab = next
  const changed = loading || previous?.id !== next?.id || previous?.url !== next?.url
  if (changed || next?.status === 'loading') clearWebMcp()
  if (changed) {
    cancelPicker()
    revision++
    toolError = undefined
    decide?.(false)
    if (!next || !devtools.allowed(next)) void devtools.revoke()
  }
  broadcast(view())
  void detectWebMcp()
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
function navigationUrl(target?: string) {
  const url = new URL(target ?? '')
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw Error(t('invalidUrl'))
  return url.href
}
function exportStyle(css: string) {
  const port = host
  if (!port || !agents?.styles) throw Error(t('styleUpdateHost'))
  const id = crypto.randomUUID()
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => finish(), 8000)
    function finish(url?: string, error?: string) {
      clearTimeout(timer)
      styleLink = undefined
      if (url && /^http:\/\/127\.0\.0\.1:\d+\/[\da-f-]+\/RightHand\.user\.css$/.test(url)) resolve(url)
      else reject(Error(error || t('styleExportFailed')))
    }
    styleLink = { id, finish }
    port.postMessage({ type: 'usercss', id, css })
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
  if (request.action === 'open_tab') {
    const url = navigationUrl(request.target)
    await chrome.tabs.create({ windowId: current.windowId, url, active: false })
    return { text: 'OK' }
  }
  if (!current.url) throw Error(t('noUrl'))
  if (!/^https?:/.test(current.url)) throw Error(t('openPage'))
  const tabId = current.id
  const target = { tabId }
  const action = request.action
  switch (action) {
    case 'style.inspect':
    case 'style.list':
    case 'style.get':
    case 'style.create':
    case 'style.update':
    case 'style.delete':
    case 'style.merge':
    case 'style.preview':
    case 'style.discard':
    case 'style.save': {
      // Older hosts describe style.save as a prompt and must not silently commit a draft.
      if (action === 'style.save' && agents?.styles !== 'crud')
        throw Error(t(hostUpdate?.state === 'ready' ? 'hostNextSession' : 'styleUpdateHost'))
      const original = session
      const check = async () => {
        await checkTab()
        if (!original || original !== session) throw Error(t('sessionEnded'))
        if (!panels.size) throw Error(t('styleOpenPanel'))
      }
      const selected = selection(current).flatMap((item) => item.selector ? [item.selector] : [])
      const result = await styles.run(current.id, () => styles.execute(current, request, selected, check))
      broadcast(view())
      return { text: JSON.stringify(result) }
    }
    case 'selection': {
      const context = selection(current)
      return { text: context.length ? JSON.stringify(context) : t('emptySelection') }
    }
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
      if (!devtools.allowed(current)) {
        const original = session
        if (!original) throw Error(t('sessionEnded'))
        await confirmAccess(t('allowDevtools', { site: new URL(current.url).origin }))
        await checkTab()
        if (session !== original) throw Error(t('sessionChanged'))
        await devtools.enable(current)
        await checkTab()
      }
      const text = await devtools.inspect(current, action, request.target)
      await checkTab()
      return { text }
    }
    case 'navigate': {
      await chrome.tabs.update(tabId, { url: navigationUrl(request.target) })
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
      addSelection(current, JSON.parse(output.result))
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
function backupStyles(input: Pick<StyleBackup, 'styles' | 'restore' | 'changed'>) {
  const port = host
  if (!port || !agents?.styleBackup) throw Error(t('noHost'))
  const id = crypto.randomUUID()
  return new Promise<SavedStyle[]>((resolve, reject) => {
    const timer = setTimeout(() => finish(false), 10000)
    const received: SavedStyle[] = []
    function finish(success: boolean) {
      if (styleTransfer?.id !== id) return
      clearTimeout(timer)
      styleTransfer = undefined
      if (success) resolve(received)
      else reject(Error(t('styleBackupFailed')))
    }
    styleTransfer = { id, received, finish }
    try {
      port.postMessage({ type: 'styleBackup', id, ...input })
    } catch (reason) {
      clearTimeout(timer)
      styleTransfer = undefined
      reject(reason)
    }
  })
}

function syncStyles() {
  const task = styles.connectBackup(backupStyles)
  broadcast(view())
  return task.then(() => broadcast(view()))
}

function disconnectBackup() {
  styleTransfer?.finish(false)
  styles.disconnectBackup()
}

function cancelSessionList(panel: Port<UI, View>) {
  const requestId = sessionLists.get(panel)
  if (!requestId) return
  sessionLists.delete(panel)
  host?.postMessage({ type: 'cancelSessionList', requestId })
}

function reconnect() {
  if (session || starting || (host && !agents)) return
  cancelHostCheck?.()
  const previous = host
  sessionLists.clear()
  disconnectBackup()
  host = undefined
  agents = undefined
  previous?.disconnect()
  connect()
}

// The installed host can change while the original native process still owns the PTY.
function checkHostUpdate(manual: boolean, feature: 'sessionList' | 'styleBackup' = 'styleBackup') {
  if (!host || !agents || agents[feature] || hostUpdate?.state === 'ready') return
  if (manual) {
    hostUpdate = { state: 'checking' }
    broadcast(view())
  }
  if (cancelHostCheck) return
  let probe: Port<Server, Client>
  try {
    probe = chrome.runtime.connectNative(nativeHostName)
  } catch (reason) {
    hostUpdate = { state: 'error', reason: String(reason) }
    broadcast(view())
    return
  }
  const timeout = setTimeout(() => finish({ state: 'error', reason: t('hostTimeout') }), 10000)
  function cancel() {
    clearTimeout(timeout)
    cancelHostCheck = undefined
    probe.disconnect()
  }
  cancelHostCheck = cancel
  function finish(result: HostUpdate) {
    if (cancelHostCheck !== cancel) return
    cancel()
    if (result.state === 'outdated' && hostUpdate?.state !== 'checking' && hostUpdate?.state !== 'error') return
    hostUpdate = result
    broadcast(view())
    if (result.state === 'ready') reconnect()
  }
  probe.onDisconnect.addListener(() => finish({
    state: 'error', reason: chrome.runtime.lastError?.message || t('connectionLost'),
  }))
  probe.onMessage.addListener((message) => {
    if (message.type === 'agents') finish(message[feature]
      ? { state: 'ready' } : { state: 'outdated', checkedAt: Date.now() })
    if (message.type === 'error') finish({ state: 'error', reason: message.error })
  })
}

function connect(background = false) {
  if (host) return
  let port: Port<Server, Client>
  try {
    port = chrome.runtime.connectNative(nativeHostName)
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
    cancelHostCheck?.()
    host = undefined
    sessionLists.clear()
    starting = false
    hostUpdate = undefined
    styleLink?.finish()
    disconnectBackup()
    styles.reset()
    if (agents || session) {
      agents = undefined
      session = undefined
      toolError = undefined
      cancelPicker()
      selections.clear()
      broadcast(view())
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
        starting = false
        error(t(message.reason))
        if (hostUpdate?.state === 'ready') reconnect()
        return
      case 'agents': {
        clearTimeout(timeout)
        cancelHostCheck?.()
        agents = message
        if (hostUpdate) {
          hostUpdate = undefined
          broadcast(view())
        }
        const synced = message.styleBackup ? syncStyles() : Promise.resolve()
        if (background) void synced.then(() => {
          // An install or startup check must not keep an idle native host running.
          if (host !== port || panels.size || session || starting) return
          disconnectBackup()
          host = undefined
          agents = undefined
          port.disconnect()
        })
        break
      }
      case 'styleBackup':
        if (styleTransfer?.id === message.id) {
          if (message.status === 'style') styleTransfer.received.push(message.style)
          else styleTransfer.finish(message.status === 'done')
        }
        return
      case 'sessions':
        // Session titles belong only to the panel that requested them.
        for (const [panel, requestId] of sessionLists) {
          if (requestId !== message.requestId) continue
          sessionLists.delete(panel)
          panel.postMessage(message)
          break
        }
        return
      case 'usercss':
        if (styleLink?.id === message.id) styleLink.finish(message.url, message.error)
        return
      case 'started':
        starting = false
        session = new TerminalSession(message)
        // A native picker can change directories after startup. Only a new session has a known cwd.
        if (!message.resumed && message.cwd !== sessionFolders[message.agent]) {
          sessionFolders = { ...sessionFolders, [message.agent]: message.cwd }
          void chrome.storage.local.set({ sessionFolders }).catch(error)
          broadcast(view())
        }
        break
      case 'exit':
        starting = false
        cancelPicker()
        styles.reset()
        styleLink?.finish()
        session = undefined
        toolError = undefined
        selections.clear()
        broadcast(view())
        decide?.(false)
        void devtools.revoke()
        break
      case 'error':
        starting = false
        break
      case 'data':
        session?.append(message.data)
        break
      case 'tool': {
        const original = session
        const requestedRevision = revision
        void execute(message.request)
          .catch((reason): Response => ({ error: String(reason) }))
          .then((result) => {
            if (new TextEncoder().encode(JSON.stringify(result)).length > 6000000)
              result = { error: t('tooLarge') }
            if (host !== port) return
            if (session === original && revision === requestedRevision) {
              const { action } = message.request
              if (result.error && (action === 'read' || action === 'screenshot')) {
                toolError = { id: message.id, action, text: result.error }
                broadcast(view())
              } else if (toolError && !result.error) {
                toolError = undefined
                broadcast(view())
              }
            }
            port.postMessage({ type: 'result', id: message.id, result })
          })
        return
      }
    }
    broadcast(message)
    if ((message.type === 'exit' || message.type === 'error') && hostUpdate?.state === 'ready') reconnect()
  })
}
async function configure() {
  const popup = settings.popup || !chrome.sidePanel?.open
  if (chrome.sidePanel?.setPanelBehavior)
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !popup })
  await chrome.action.setPopup({ popup: popup ? 'panel.html?popup' : '' })
}
const ready = Promise.all([
  chrome.storage.local.get(settings),
  chrome.storage.local.get({ sessionFolders }),
  styles.ready,
]).then(([value, folders]) => {
  settings = { ...value, confirmations: { ...settings.confirmations, ...value.confirmations } }
  sessionFolders = folders.sessionFolders
  return configure()
})
let saving = ready
async function handle(message: UI, panel: Port<UI, View>) {
  switch (message.type) {
    case 'listSessions': {
      cancelSessionList(panel)
      const { requestId, agent } = message
      if (!host || !agents?.sessionList || !agents.agents.includes(agent) || session || starting) {
        panel.postMessage({ type: 'sessions', requestId, agent, error: 'sessionListFailed' })
        return
      }
      sessionLists.set(panel, requestId)
      host.postMessage(message)
      return
    }
    case 'cancelSessionList':
      if (sessionLists.get(panel) === message.requestId) cancelSessionList(panel)
      return
    case 'style': {
      const current = tab
      const check = async () => {
        await refreshTab()
        if (!panels.has(panel) || message.revision !== revision || tab?.id !== current?.id)
          throw Error(t('tabChanged'))
      }
      let error: string | undefined
      try {
        if (!current) throw Error(t('openTab'))
        await styles.run(current.id, () => styles.change(current, message.id, message.change, check, exportStyle))
      } catch (reason) {
        error = reason instanceof Error ? reason.message : String(reason)
      }
      broadcast(view())
      if (panels.has(panel)) panel.postMessage({ type: 'styleResult', requestId: message.requestId, error })
      return
    }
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
          if (change.screenshots && toolError?.action === 'screenshot') toolError = undefined
          if (change.popup !== undefined) await configure()
          broadcast(view())
        })
        .catch(error)
      await saving
      return
    case 'dismissToolError':
      if (toolError?.id === message.id) {
        toolError = undefined
        broadcast(view())
      }
      return
    case 'clear': {
      if (!tab || message.revision !== revision) return
      const items = selection(tab)
      if (message.index !== undefined) items.splice(message.index, 1)
      if (message.index === undefined || !items.length) selections.delete(tab.id)
      broadcast(view())
      return
    }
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
    case 'checkHostUpdate':
      checkHostUpdate(message.manual, message.feature)
      return
    case 'retryStyleBackup':
      if (agents?.styleBackup) await syncStyles()
      return
    case 'retry':
      reconnect()
      return
    case 'result':
      return
    case 'resize':
      if (session) session.info.size = { cols: message.cols, rows: message.rows }
      break
    case 'resume':
    case 'start':
      await refreshTab()
      if (starting || session) throw Error(t('agentRunning'))
      if (message.type === 'resume' && !agents?.resume) throw Error(t('resumeUpdateHost'))
      // The update may have finished while the popup or the styles panel was closed.
      if (message.type === 'start' && agents && !agents.styleBackup) reconnect()
      if (!host) throw Error(t('noHost'))
      starting = true
      try {
        host.postMessage(message)
      } catch (reason) {
        starting = false
        throw reason
      }
      return
  }
  if (!host) throw Error(t('noHost'))
  host.postMessage(message)
}
chrome.runtime.onConnect.addListener((panel) => {
  if (panel.name !== 'panel') {
    const preview = webMcp
    if (panel.name !== preview?.channel || panel.sender?.tab?.id !== tab?.id || panel.sender?.frameId !== 0) {
      panel.disconnect()
      return
    }
    preview.port = panel
    panel.onMessage.addListener((tools) => updateWebMcp(preview, tools))
    panel.onDisconnect.addListener(() => {
      if (preview !== webMcp) return
      webMcp = undefined
      broadcast(view())
    })
    return
  }
  if (!panel.sender?.url?.startsWith(chrome.runtime.getURL('panel.html'))) return
  setBrowserLanguage()
  panels.add(panel)
  panel.onDisconnect.addListener(() => {
    panels.delete(panel)
    cancelSessionList(panel)
    if (!panels.size) {
      clearWebMcp()
      styles.reset()
      decide?.(false)
    }
  })
  panel.onMessage.addListener((message) => void handle(message, panel).catch(error))
  void ready
    .then(async () => {
      await refreshTab()
      if (!panels.has(panel)) return
      void detectWebMcp()
      panel.postMessage(view())
      if (agents) panel.postMessage(agents)
      if (session) {
        panel.postMessage(session.info)
        panel.postMessage({ type: 'replay', data: session.history })
      }
      connect()
    })
    .catch(error)
})
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  // An immediate switch back can supersede the query for the intermediate tab.
  if (tab?.windowId === windowId && tab.id !== tabId) bind()
  followActiveTab()
})
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId >= 0 && tab && tab.windowId !== windowId) bind()
  followActiveTab()
})
chrome.tabs.onRemoved.addListener((id) => {
  selections.delete(id)
  styles.forget(id)
  if (tab?.id === id) {
    bind()
    followActiveTab()
  }
})
chrome.tabs.onUpdated.addListener((id, change, next) => {
  const loading = change.status === 'loading'
  const navigating = change.url !== undefined || loading
  if (navigating || change.status === 'complete') styles.navigation(next, navigating)
  if (change.url !== undefined && selections.get(id)?.url !== change.url) selections.delete(id)
  if (
    id === tab?.id &&
    next.active &&
    (change.url || change.title || change.status || 'favIconUrl' in change)
  )
    bind(next, loading)
})
function restoreStyles() {
  void ready.then(() => {
    connect(true)
    return styles.applyOpenTabs()
  }).catch(error)
}
chrome.runtime.onStartup.addListener(restoreStyles)
chrome.runtime.onInstalled.addListener(() => {
  setBrowserLanguage()
  restoreStyles()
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
  if (label) addSelection(current, [{ label }])
  broadcast(view())
  void chrome.sidePanel?.open({ windowId: current.windowId }).catch(error)
})
