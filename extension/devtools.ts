import { browser as chrome, type Tab } from './api.js'
import { t } from './i18n.js'
let grant: { tabId: number; origin: string; expires: number; attached: boolean } | undefined
let connecting = false
const logs: { console: string[]; network: string[] } = { console: [], network: [] }
function webOrigin(tab: Tab) {
  if (tab.url && /^https?:/.test(tab.url)) return new URL(tab.url).origin
}
function active(tabId: number) {
  if (grant?.tabId === tabId && Date.now() < grant.expires) return grant
}
export function allowed(tab: Tab) {
  const current = active(tab.id)
  return current !== undefined && current.origin === webOrigin(tab)
}
function reset() {
  grant = undefined
  logs.console = []
  logs.network = []
}
export async function revoke() {
  const previous = grant
  reset()
  if (previous?.attached) await chrome.debugger.detach({ tabId: previous.tabId }).catch(console.error)
}
chrome.debugger.onDetach.addListener(({ tabId }) => {
  if (grant?.tabId === tabId) reset()
})
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === 'revoke' && grant && Date.now() >= grant.expires) void revoke()
})
chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  if (!active(tabId)?.attached || connecting) return
  if (method === 'Runtime.consoleAPICalled') {
    const args = params.args as Array<{ value?: unknown; description?: string }>
    logs.console.push(
      args
        .map((a) => String(a.value ?? a.description))
        .join(' ')
        .slice(0, 1000),
    )
  } else if (method === 'Network.responseReceived') {
    const response = params.response as { status: number; url: string }
    const url = new URL(response.url)
    if (/^https?:$/.test(url.protocol))
      logs.network.push(response.status + ' ' + url.origin + url.pathname)
  }
  if (logs.network.length > 100) logs.network.shift()
  if (logs.console.length > 100) logs.console.shift()
})
export async function enable(tab: Tab) {
  if (connecting) throw Error(t('devtoolsConnecting'))
  const origin = webOrigin(tab)
  if (!origin) throw Error(t('openPage'))
  const tabId = tab.id
  connecting = true
  const previous = revoke()
  const current = { tabId, origin, expires: Date.now() + 15 * 60 * 1000, attached: false }
  grant = current
  try {
    await previous
    if (grant !== current) throw Error(t('sessionChanged'))
    await chrome.debugger.attach({ tabId }, '1.3')
    if (grant !== current) {
      await chrome.debugger.detach({ tabId })
      throw Error(t('sessionChanged'))
    }
    current.attached = true
    await chrome.alarms.create('revoke', { when: current.expires })
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable')
    await chrome.debugger.sendCommand({ tabId }, 'Network.enable')
    const actual = await chrome.tabs.get(tabId)
    if (grant !== current || !actual.active || !allowed(actual)) throw Error(t('sessionChanged'))
  } catch (e) {
    if (grant === current) await revoke()
    throw e
  } finally {
    connecting = false
  }
}
export async function inspect(
  tab: Tab,
  action: 'console' | 'network' | 'evaluate',
  expression?: string,
) {
  if (connecting) throw Error(t('devtoolsConnecting'))
  if (!allowed(tab)) throw Error(t('devtoolsExpired'))
  if (action !== 'evaluate') return logs[action].join('\n') || t('recording')
  return JSON.stringify(
    await chrome.debugger.sendCommand({ tabId: tab.id }, 'Runtime.evaluate', {
      expression,
      returnByValue: true,
      timeout: 5000,
    }),
  )
}
