import type { Agent, Client, Server } from '../protocol.js'
import type { SavedStyle, StyleChanges } from '../style.js'
import type { StyleChange, StyleView } from './style-model.js'
export type Tab = {
  id: number
  windowId: number
  active: boolean
  status?: string
  url?: string
  title?: string
  favIconUrl?: string
  incognito: boolean
}
export type Settings = {
  tabs: boolean
  screenshots: boolean
  popup: boolean
  confirmations: { click: boolean; web_call: boolean }
}
export type SettingsChange = Partial<Omit<Settings, 'confirmations'>> & {
  confirmations?: Partial<Settings['confirmations']>
}
export type Attachment = { label: string; selector?: string; tag?: string }
export type WebMcpTool = { name: string; description?: string }
export type WebMcpSummary = { count: number; tools: WebMcpTool[] }
export type HostUpdate =
  | { state: 'checking' | 'ready' }
  | { state: 'outdated'; checkedAt: number }
  | { state: 'error'; reason: string }
export type Session = Extract<Server, { type: 'started' }> & {
  size?: Pick<Extract<Client, { type: 'resize' }>, 'cols' | 'rows'>
}
export type SessionFolders = Partial<Record<Agent, string>>
export type UI =
  | Exclude<Client, { type: 'usercss' | 'styleBackup' }>
  | { type: 'style'; id: string; revision: number; requestId: string; change: StyleChange }
  | { type: 'pick' | 'retry' | 'retryStyleBackup' }
  | { type: 'checkHostUpdate'; manual: boolean; feature?: 'sessionList' | 'styleBackup' }
  | { type: 'finishPick'; save: boolean }
  | { type: 'dismissToolError'; id: string }
  | { type: 'clear'; revision: number; index?: number }
  | { type: 'deny' | 'allow'; id: string }
  | { type: 'settings'; change: SettingsChange }
export type View =
  | Exclude<Server, { type: 'started' | 'usercss' | 'styleBackup' }>
  | { type: 'styleResult'; requestId: string; error?: string }
  | Session
  | { type: 'hostDisconnected'; reason: string }
  | { type: 'replay'; data: string }
  | {
      type: 'view'
      settings: Settings
      sessionFolders: SessionFolders
      title: string
      favIconUrl?: string
      revision: number
      context: Attachment[]
      webMcp?: WebMcpSummary
      hostUpdate?: HostUpdate
      styles?: StyleView
      picking: boolean
      permission?: { id: string; text: string }
      toolError?: { id: string; action: 'read' | 'screenshot'; text: string }
    }
type Event<T extends unknown[]> = {
  addListener(fn: (...args: T) => void): void
  removeListener(fn: (...args: T) => void): void
}
export type Port<In, Out> = {
  name: string
  sender?: { url?: string; tab?: Tab; frameId?: number }
  postMessage(m: Out): void
  onMessage: Event<[In]>
  onDisconnect: Event<[]>
  disconnect(): void
}
export type WebMcpPort = Port<WebMcpTool[], never> & { name: `webmcp:${string}` }
type PanelPort = Port<UI, View> & { name: 'panel' }
type Debuggee = { tabId: number }
type InjectionTarget = Debuggee & { documentIds?: string[] }
type StyleInjection = { target: InjectionTarget; css: string; origin: 'USER' }
type RestoredStyles = { type: 'restoredStyles'; layers: string[] }
export type StoredStyles = { styles: SavedStyle[] | null; styleBackup: { changed: StyleChanges; restore: boolean } | null }
type StoredData = Settings | StoredStyles | { sessionFolders: SessionFolders }
interface Browser {
  i18n: {
    getUILanguage(): string
  }
  runtime: {
    id: string
    getManifest(): { version: string; homepage_url: string }
    connect(options: { name: WebMcpPort['name'] }): Port<never, WebMcpTool[]>
    connect(options: { name: 'panel' }): Port<View, UI>
    connectNative(name: string): Port<Server, Client>
    sendMessage(message: RestoredStyles): Promise<void>
    onMessage: Event<[RestoredStyles, { tab?: Tab; frameId?: number; documentId?: string }]>
    onConnect: Event<[PanelPort | WebMcpPort]>
    onInstalled: Event<[]>
    onStartup: Event<[]>
    getURL(path: string): string
    lastError?: { message: string }
  }
  sidePanel?: {
    open(options: { windowId: number }): Promise<void>
    setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void>
  }
  action: { setPopup(options: { popup: string }): Promise<void> }
  contextMenus: {
    create(options: object): void
    onClicked: Event<[{ menuItemId: string; selectionText?: string }, Tab]>
  }
  storage: {
    local: {
      get<T extends StoredData>(defaults: T): Promise<T>
      set(data: StoredData): Promise<void>
    }
  }
  windows: { onFocusChanged: Event<[number]> }
  tabs: {
    get(id: number): Promise<Tab>
    query(options: object): Promise<Tab[]>
    create(options: { windowId: number; url: string; active: boolean }): Promise<Tab>
    update(id: number, options: object): Promise<Tab>
    captureVisibleTab(windowId: number, options: object): Promise<string>
    onActivated: Event<[{ tabId: number; windowId: number }]>
    onUpdated: Event<
      [number, { url?: string; title?: string; favIconUrl?: string; status?: string }, Tab]
    >
    onRemoved: Event<[number]>
  }
  scripting: {
    insertCSS(options: StyleInjection): Promise<void>
    removeCSS(options: StyleInjection): Promise<void>
    executeScript<T, A extends unknown[]>(options: {
      target: InjectionTarget
      func: (...args: A) => T
      args: A
      injectImmediately?: boolean
      world?: 'MAIN' | 'ISOLATED'
    }): Promise<{ result: Awaited<T>; documentId: string }[]>
  }
  debugger: {
    attach(target: Debuggee, version: string): Promise<void>
    detach(target: Debuggee): Promise<void>
    sendCommand(target: Debuggee, method: string, params?: object): Promise<unknown>
    onEvent: Event<[Debuggee, string, Record<string, unknown>]>
    onDetach: Event<[Debuggee]>
  }
  alarms: {
    create(name: string, options: { when: number }): Promise<void>
    onAlarm: Event<[{ name: string }]>
  }
}
export const browser = (globalThis as unknown as { chrome: Browser }).chrome
