import { browser as chrome } from './api.js'
import { t } from './i18n.js'
let attached: number | undefined
let expires = 0
const logs: { console: string[]; network: string[] } = { console: [], network: [] }
export function allowed(id: number) {
  return attached === id && Date.now() < expires
}
function reset() {
  attached = undefined
  expires = 0
  logs.console = []
  logs.network = []
}
export async function revoke() {
  const tabId = attached
  reset()
  if (tabId !== undefined) await chrome.debugger.detach({ tabId }).catch(console.error)
}
chrome.debugger.onDetach.addListener(({ tabId }) => {
  if (attached === tabId) reset()
})
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === 'revoke' && Date.now() >= expires) void revoke()
})
chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  if (!allowed(tabId)) return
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
let connecting = false
export async function enable(tabId: number, valid: (url?: string) => boolean) {
  if (connecting) throw Error(t('devtoolsConnecting'))
  connecting = true
  try {
    await revoke()
    await chrome.debugger.attach({ tabId }, '1.3')
    attached = tabId
    const deadline = Date.now() + 15 * 60 * 1000
    await chrome.alarms.create('revoke', { when: deadline })
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable')
    await chrome.debugger.sendCommand({ tabId }, 'Network.enable')
    const actual = await chrome.tabs.get(tabId)
    if (attached !== tabId || !valid(actual.url)) throw Error(t('sessionChanged'))
    expires = deadline
  } catch (e) {
    await revoke()
    throw e
  } finally {
    connecting = false
  }
}
export async function inspect(
  tabId: number,
  action: 'console' | 'network' | 'evaluate',
  expression?: string,
) {
  if (!allowed(tabId)) throw Error(t('devtoolsExpired'))
  if (action !== 'evaluate') return logs[action].join('\n') || t('recording')
  return JSON.stringify(
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
      expression,
      returnByValue: true,
      timeout: 5000,
    }),
  )
}
