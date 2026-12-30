import { t } from './i18n.js'
import type { browser, WebMcpPort, WebMcpTool } from './api.js'
import type { Request } from '../protocol.js'
type WebTool = WebMcpTool & { inputSchema: unknown }
declare global {
  interface Document {
    modelContext?: EventTarget & {
      getTools(): Promise<WebTool[]>
      executeTool(tool: WebTool, input: object | string): Promise<unknown>
    }
  }
  interface Window {
    finishRightHandPicker?: (save: boolean) => void
  }
}

// A page-provided API cannot access extension ports. Relay its preview only.
export function relayWebMcp(channel: WebMcpPort['name'], event: string) {
  const { chrome } = globalThis as unknown as { chrome: typeof browser }
  const port = chrome.runtime.connect({ name: channel })
  const forward = (change: Event) => {
    if (change instanceof CustomEvent && Array.isArray(change.detail)) port.postMessage(change.detail)
  }
  document.addEventListener(event, forward)
  port.onDisconnect.addListener(() => {
    document.removeEventListener(event, forward)
    document.dispatchEvent(new Event(event + ':stop'))
  })
}

export async function previewWebMcp(
  watch?: { channel: WebMcpPort['name'] } | { event: string },
): Promise<WebMcpTool[] | null | 'watching' | 'relay'> {
  const api = document.modelContext
  if (typeof api?.getTools !== 'function' || typeof api.executeTool !== 'function') return null

  const snapshot = async () => {
    const tools = await api.getTools()
    return tools.map((tool) => ({
      name: tool?.name,
      description: typeof tool?.description === 'string' ? tool.description.slice(0, 300) : undefined,
    }))
  }

  if (typeof api.addEventListener !== 'function') return snapshot()
  if (!watch) return 'relay'
  const controller = new AbortController()
  let send: (tools: WebMcpTool[]) => void
  if ('channel' in watch) {
    const { chrome } = globalThis as unknown as { chrome: typeof browser }
    const port = chrome.runtime.connect({ name: watch.channel })
    port.onDisconnect.addListener(() => controller.abort())
    send = (tools) => port.postMessage(tools)
  } else {
    const { event } = watch
    document.addEventListener(event + ':stop', () => controller.abort(), { once: true })
    send = (tools) => document.dispatchEvent(new CustomEvent(event, { detail: tools }))
  }
  let version = 0
  async function update() {
    const request = ++version
    const tools = await snapshot().catch(() => [])
    if (!controller.signal.aborted && request === version) send(tools)
  }
  api.addEventListener('toolchange', update, { signal: controller.signal })
  void update()
  return 'watching'
}

export function finishPicker(save: boolean) {
  window.finishRightHandPicker?.(save)
}

export function pageMessages() {
  return {
    elementNotFound: t('elementNotFound'),
    elementDisabled: t('elementDisabled'),
    cancel: t('cancel'),
    done: t('done'),
    pickElements: t('pickElements'),
    selected: t('selected'),
    webUnavailable: t('webUnavailable'),
    unknownTool: t('unknownTool'),
  }
}

// Chromium сериализует функцию для выполнения в документе без внешних замыканий.
export async function page(
  request: Request | { action: 'pick' },
  labels: ReturnType<typeof pageMessages>,
): Promise<string> {
  function selector(element: Element): string {
    const path: string[] = []
    let node: Element | null = element
    while (node) {
      if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        path.unshift('#' + CSS.escape(node.id))
        break
      }
      const index = node.parentElement ? Array.from(node.parentElement.children).indexOf(node) + 1 : 1
      path.unshift(node.localName + ':nth-child(' + index + ')')
      node = node.parentElement
    }
    return path.join('>')
  }
  function describe(el: Element) {
    return {
      selector: selector(el),
      label: (
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('alt') ||
        el.getAttribute('title') ||
        (el instanceof HTMLElement ? el.innerText : el.textContent)?.trim() ||
        el.querySelector('img[alt]')?.getAttribute('alt') ||
        el.localName
      )
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 200),
    }
  }
  try {
    switch (request.action) {
      case 'read': {
        const offset = request.offset ?? 0
        const text = document.body.innerText
        const controls = Array.from(
          document.querySelectorAll(
            'a[href],button,select,input:not([type=hidden]),textarea,[role=button],[role=link]',
          ),
        )
          .filter((el) => el.getClientRects().length)
          .slice(0, 150)
          .map(describe)
        return JSON.stringify({
          title: document.title,
          page: location.origin + location.pathname,
          text: text.slice(offset, offset + 16000),
          length: text.length,
          controls,
        })
      }
      case 'click': {
        const element = document.querySelector(request.target ?? '')
        if (!(element instanceof HTMLElement) || !element.getClientRects().length)
          throw Error(labels.elementNotFound)
        if (element.matches('input[type=password],input[type=file],:disabled'))
          throw Error(labels.elementDisabled)
        element.scrollIntoView({ block: 'center' })
        element.click()
        return 'OK'
      }
      case 'pick':
        return await new Promise<string>((resolve) => {
          window.finishRightHandPicker?.(false)
          const root = document.createElement('div')
          root.style.cssText =
            'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important'
          const shadow = root.attachShadow({ mode: 'closed' })
          const style = document.createElement('style')
          style.textContent = `
            .mark { position:fixed;box-sizing:border-box;outline:2px solid #ffbe5c;background:#ffbe5c22;border-radius:4px;pointer-events:none }
            .mark span { position:absolute;top:0;left:0;padding:2px 6px;background:#ffbe5c;color:#191715;font:600 13px system-ui;border-radius:4px }
            .bar { position:fixed;bottom:18px;left:50%;transform:translateX(-50%);display:flex;gap:10px;align-items:center;padding:8px 10px 8px 16px;box-shadow:0 6px 24px #0005;border:1px solid #ffffff26;border-radius:14px;background:#211e22;color:white;font:14px system-ui;pointer-events:auto;white-space:nowrap;max-width:92vw }
            .bar span {overflow:hidden;text-overflow:ellipsis}
            button { color:inherit;background:#ffffff1a;border:none;border-radius:8px;padding:8px 12px;font:inherit;cursor:pointer }
            button:last-child {color:#171410;background:#ffbe5c}
            button:disabled {opacity:.5;cursor:default}
          `
          const bar = document.createElement('div')
          bar.className = 'bar'
          const hint = document.createElement('span')
          const cancel = document.createElement('button')
          cancel.textContent = labels.cancel + ' · Esc'
          const done = document.createElement('button')
          done.textContent = labels.done + ' · Enter'
          bar.append(hint, cancel, done)
          const markers = document.createElement('div')
          shadow.append(style, markers, bar)
          document.documentElement.append(root)
          const selected = new Set<Element>()
          let hovered: Element | undefined
          const controller = new AbortController()
          const options = { capture: true, signal: controller.signal }
          function draw() {
            markers.replaceChildren()
            const items = [...selected]
            if (hovered && !selected.has(hovered)) items.push(hovered)
            items.forEach((element, index) => {
              const { left, top, width, height } = element.getBoundingClientRect()
              if (!width || !height) return
              const mark = document.createElement('div')
              mark.className = 'mark'
              Object.assign(mark.style, {
                left: left + 'px',
                top: top + 'px',
                width: width + 'px',
                height: height + 'px',
              })
              if (selected.has(element)) {
                const number = document.createElement('span')
                number.textContent = String(index + 1)
                if (left >= 40) number.style.transform = 'translateX(calc(-100% - 6px))'
                else if (top >= 28) number.style.transform = 'translateY(calc(-100% - 4px))'
                else Object.assign(number.style, { left: 'auto', right: '0' })
                mark.append(number)
              } else mark.style.outlineStyle = 'dashed'
              markers.append(mark)
            })
            done.disabled = !selected.size
            hint.textContent = selected.size
              ? labels.selected + ': ' + selected.size
              : labels.pickElements
          }
          function finish(save: boolean) {
            controller.abort()
            root.remove()
            delete window.finishRightHandPicker
            if (!save) return resolve('')
            const result = [...selected]
              .filter((el) => el.isConnected)
              .map((el) => ({ ...describe(el), tag: el.localName }))
            resolve(JSON.stringify(result))
          }
          window.finishRightHandPicker = finish
          done.onclick = () => finish(true)
          cancel.onclick = () => finish(false)
          function candidate(target: EventTarget | null) {
            if (
              !(target instanceof Element) ||
              target === root ||
              target === document.body ||
              target === document.documentElement
            )
              return
            return target.closest('a[href],button,label,[role=button],[role=link]') ?? target
          }
          window.addEventListener(
            'pointermove',
            (event) => {
              const next = candidate(event.target)
              if (next !== hovered) {
                hovered = next
                draw()
              }
            },
            options,
          )
          window.addEventListener('scroll', draw, options)
          window.addEventListener('resize', draw, options)
          window.addEventListener(
            'visibilitychange',
            () => {
              if (document.hidden) finish(false)
            },
            options,
          )
          window.addEventListener('pagehide', () => finish(false), options)
          window.addEventListener(
            'keydown',
            (event) => {
              if (event.key !== 'Escape' && event.key !== 'Enter') return
              if (event.key === 'Enter' && event.target === root) return
              event.stopImmediatePropagation()
              event.preventDefault()
              if (event.key === 'Escape') finish(false)
              else if (selected.size) finish(true)
            },
            options,
          )
          for (const name of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick']) {
            window.addEventListener(
              name,
              (event) => {
                if (event.target === root) return
                event.preventDefault()
                event.stopImmediatePropagation()
                const element = candidate(event.target)
                if (!event.isTrusted || name !== 'click' || !element) return
                if (!selected.delete(element)) selected.add(element)
                draw()
              },
              options,
            )
          }
          draw()
        })
      case 'web_tools':
      case 'web_call': {
        const api = document.modelContext
        if (!api?.getTools) throw Error(labels.webUnavailable)
        const tools = await api.getTools()
        if (request.action === 'web_tools')
          return JSON.stringify(
            tools.map(({ name, description, inputSchema }) => ({
              name,
              description,
              inputSchema: typeof inputSchema === 'string' ? JSON.parse(inputSchema) : inputSchema,
            })),
          )
        const matches = tools.filter((tool) => tool.name === request.target)
        if (matches.length !== 1) throw Error(labels.unknownTool)
        // Before Chrome 155, executeTool required a second argument even for tools without a schema.
        const [tool] = matches
        const input = request.input || '{}'
        const stringInput = typeof tool.inputSchema === 'string' ||
          (tool.inputSchema == null && api instanceof EventTarget && api.executeTool.length === 2)
        const result = await api.executeTool(tool, stringInput ? input : JSON.parse(input))
        return typeof result === 'string' ? result : JSON.stringify(result ?? null)
      }
      default:
        throw Error('Unsupported action')
    }
  } catch (error) {
    return 'ERROR: ' + String(error)
  }
}
