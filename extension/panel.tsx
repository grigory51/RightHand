import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Alert,
  Button,
  Card,
  Label,
  Link,
  Flex,
  Icon,
  Modal,
  Provider,
  Select,
  Spin,
  Switch,
  Text,
  TextInput,
  configure,
} from '@gravity-ui/uikit'
import {
  ArrowRight,
  ArrowRotateRight,
  ArrowUpRightFromSquare,
  CircleStop,
  Folder,
  Gear,
  Globe,
  Shield,
  Target,
  Terminal as TerminalIcon,
} from '@gravity-ui/icons'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { browser as chrome, type Session, type Settings, type UI, type View } from './api.js'
import { setBrowserLanguage, t } from './i18n.js'
import { HostSetup } from './components/HostSetup/HostSetup.js'
import { InstallCommand } from './components/InstallCommand/InstallCommand.js'
import { WebMcpBadge } from './components/WebMcpBadge/WebMcpBadge.js'
import { agents as catalog, agentNames, type Agent } from '../protocol.js'
import '@fontsource/inter/400.css'
import '@fontsource/inter/600.css'
import '@gravity-ui/uikit/styles/styles.css'
import '@xterm/xterm/css/xterm.css'
import './panel.css'

const lang = setBrowserLanguage()
document.documentElement.lang = lang
configure({ lang })
const popup = location.search === '?popup'
document.body.classList.toggle('popup', popup)

const settingsLabels: Record<Exclude<keyof Settings, 'confirmations'>, string> = {
  tabs: t('tabs'),
  screenshots: t('screenshots'),
  popup: t('popup'),
}

function TabIcon({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed || !/^(https?:\/\/|data:image\/)/i.test(src)) return <Icon data={Globe} size={16} />
  return (
    <img
      src={src}
      width={16}
      height={16}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  )
}

function Panel() {
  const connection = useRef<ReturnType<typeof chrome.runtime.connect> | null>(null)
  const send = (message: UI) => connection.current?.postMessage(message)
  const [view, setView] = useState<Extract<View, { type: 'view' }>>()
  const [agents, setAgents] = useState<Agent[]>()
  const [agent, setAgent] = useState<Agent>()
  const [cwd, setCwd] = useState('')
  const [session, setSession] = useState<Session>()
  const [dialog, setDialog] = useState<'settings' | 'stop'>()
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>()
  const [starting, setStarting] = useState(false)
  const [installCheck, setInstallCheck] = useState<'pending' | 'done'>()
  const [disconnected, setDisconnected] = useState(false)
  const [hostFailure, setHostFailure] = useState<{
    reason: string
    checking: boolean
    checkedAt?: string
  }>()
  const [saving, setSaving] = useState<keyof typeof settingsLabels | keyof Settings['confirmations']>()
  const terminalHost = useRef<HTMLElement>(null)
  const terminal = useRef<Terminal | null>(null)
  const permission = view?.permission

  useLayoutEffect(() => {
    if (disconnected) return
    const port = chrome.runtime.connect({ name: 'panel' })
    connection.current = port
    const host = terminalHost.current!
    let observer: ResizeObserver | undefined
    function stop() {
      observer?.disconnect()
      terminal.current?.dispose()
      terminal.current = null
      host.replaceChildren()
      setSession(undefined)
      setStarting(false)
      setInstallCheck(undefined)
      setDialog(undefined)
    }
    port.onMessage.addListener((message) => {
      switch (message.type) {
        case 'view':
          setView(message)
          setSaving(undefined)
          if (message.permission) setDialog(undefined)
          break
        case 'agents':
          setHostFailure(undefined)
          setAgents(message.agents)
          setInstallCheck((state) => (state === 'pending' ? 'done' : undefined))
          setAgent((old) => old ?? message.agents[0] ?? agentNames[0])
          setNotice(undefined)
          break
        case 'hostDisconnected':
          if (terminal.current) stop()
          setStarting(false)
          setInstallCheck(undefined)
          setAgents(undefined)
          setNotice(undefined)
          setHostFailure((prev) => ({
            reason: message.reason,
            checking: false,
            checkedAt: prev?.checking ? new Date().toLocaleTimeString(lang) : prev?.checkedAt,
          }))
          break
        case 'error':
          setStarting(false)
          setInstallCheck(undefined)
          setHostFailure((prev) => prev?.checking ? { ...prev, checking: false } : prev)
          setSaving(undefined)
          setNotice({ text: message.error, error: true })
          break
        case 'exit':
          stop()
          setNotice({ text: t('sessionExit', { code: message.code }), error: message.code !== 0 })
          break
        case 'started': {
          stop()
          setNotice(undefined)
          setSession(message)
          const styles = getComputedStyle(host)
          const term = new Terminal({
            ...message.size,
            fontSize: 13,
            fontFamily: styles.getPropertyValue('--g-font-family-monospace'),
            vtExtensions: { kittyKeyboard: true },
            theme: {
              background: styles.backgroundColor,
              foreground: styles.color,
              cursor: styles.color,
            },
            cursorBlink: true,
          })
          terminal.current = term
          const fit = new FitAddon()
          term.loadAddon(fit)
          term.open(host)
          term.onData((data) => {
            if (!term.options.disableStdin) send({ type: 'input', data })
          })
          term.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }))
          observer = new ResizeObserver(() => {
            if (host.clientWidth && host.clientHeight) fit.fit()
          })
          observer.observe(host)
          break
        }
        case 'replay': {
          const term = terminal.current
          if (term && message.data) {
            term.options.disableStdin = true
            term.write(message.data, () => {
              term.options.disableStdin = false
            })
          }
          break
        }
        case 'data':
          terminal.current?.write(message.data)
      }
    })
    port.onDisconnect.addListener(() => {
      if (port !== connection.current) return
      stop()
      setHostFailure((prev) => prev && { ...prev, checking: false })
      setView(undefined)
      setAgents([])
      connection.current = null
      setDisconnected(true)
      setNotice(undefined)
    })
    return () => {
      observer?.disconnect()
      terminal.current?.dispose()
      connection.current = null
      port.disconnect()
    }
  }, [disconnected])

  const retryHost = useCallback((manual: boolean) => {
    if (!chrome.runtime.id) {
      location.reload()
      return
    }
    if (manual) setHostFailure((prev) => prev && { ...prev, checking: true })
    // Chrome can stop the service worker while the user is in the terminal.
    if (connection.current) connection.current.postMessage({ type: 'retry' })
    else setDisconnected(false)
  }, [])

  useLayoutEffect(() => {
    if (session && !permission && !dialog && !view?.picking) terminal.current?.focus()
  }, [session, permission, dialog, view?.picking])

  useLayoutEffect(() => {
    if (!permission && (!view?.picking || dialog)) return
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Enter') return
      if (event.key === 'Enter' && (permission || event.target instanceof HTMLButtonElement)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (permission) send({ type: 'deny', id: permission.id })
      else send({ type: 'finishPick', save: event.key === 'Enter' })
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [view?.picking, dialog, permission])
  const close = () => {
    if (permission) send({ type: 'deny', id: permission.id })
    else setDialog(undefined)
  }
  const problem = disconnected && !hostFailure ? t('disconnected') : view?.toolError || notice?.text
  return (
    <Flex className="panel" direction="column">
      <Flex className="toolbar" gap="spacing-1" alignItems="center">
        <TabIcon key={view?.favIconUrl} src={view?.favIconUrl} />
        <Text id="title" className="tab-title" ellipsis title={view?.title} aria-live="polite">
          {view?.title || t('currentTab')}
        </Text>
        {view?.webMcp && <WebMcpBadge key={view.revision} {...view.webMcp} />}
        <Button
          id="pick"
          view="flat"
          size="l"
          title={t('pickTitle')}
          aria-label={t('pickTitle')}
          disabled={!view || view.picking}
          onClick={() => {
            send({ type: 'pick' })
            if (popup) window.close()
          }}
        >
          <Icon data={Target} />
        </Button>
        <Button
          id="settings"
          view="flat"
          size="l"
          title={t('settings')}
          aria-label={t('settings')}
          disabled={!view}
          onClick={() => setDialog('settings')}
        >
          <Icon data={Gear} />
        </Button>
        {session && (
          <Button
            id="stop"
            view="flat"
            size="l"
            title={t('stopAgent', { agent: catalog[session.agent].label })}
            aria-label={t('endSession')}
            onClick={() => setDialog('stop')}
          >
            <Icon data={CircleStop} />
          </Button>
        )}
      </Flex>
      {view?.picking && (
        <Flex className="selection" alignItems="center" gap="spacing-2">
          <Text className="tab-title" ellipsis title={t('pick')}>{t('pick')}</Text>
          <Button size="s" onClick={() => send({ type: 'finishPick', save: false })}>{t('cancel')}</Button>
          <Button size="s" view="action" onClick={() => send({ type: 'finishPick', save: true })}>
            {t('done')}
          </Button>
        </Flex>
      )}
      {!view?.picking && !!view?.context.length && (
        <Flex className="attachments" alignItems="center" gap="spacing-2">
          {view.context.map((item, index) => (
            <Label
              key={item.selector ?? item.label}
              type="close"
              size="s"
              className="attachment"
              title={item.label}
              icon={<Text color="secondary">{index + 1}</Text>}
              closeButtonLabel={t('remove', { label: item.label })}
              onCloseClick={() => send({ type: 'clear', revision: view.revision, index })}
            >
              {item.label}
            </Label>
          ))}
        </Flex>
      )}
      {problem && (
        <div className="notice" role="status">
          <Alert theme={disconnected || view?.toolError || notice?.error ? 'danger' : 'info'} message={problem} />
        </div>
      )}
      {!session && (
        <Flex className="launch" direction="column" gap="spacing-5">
          {!agents && !notice && !hostFailure && (
            <Flex alignSelf="center" alignItems="center" gap="spacing-2" role="status">
              <Spin size="s" />
              {t('connecting')}
            </Flex>
          )}
          {hostFailure ? (
            <HostSetup {...hostFailure} onRetry={retryHost} />
          ) : agents && agent && !disconnected && !(notice?.error && !agents.length) ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                if (!agents.includes(agent)) return
                setStarting(true)
                setNotice(undefined)
                send({ type: 'start', agent, cwd: cwd.trim() })
              }}
            >
              <Flex className="launch-fields" direction="column">
                <Flex alignItems="center" gap="spacing-2">
                  <Icon data={TerminalIcon} size={24} />
                  <Text variant="header-1">{t('newSession')}</Text>
                </Flex>
                <Flex direction="column" gap="spacing-2">
                  <label htmlFor="agent">
                    <Text variant="subheader-2">{t('agent')}</Text>
                  </label>
                  <Select
                    id="agent"
                    size="xl"
                    width="max"
                    value={[agent]}
                    disabled={starting || installCheck === 'pending'}
                    options={agentNames.map((value) => ({
                      value,
                      content: catalog[value].label,
                      data: { available: agents.includes(value) },
                    }))}
                    renderOption={(option) => (
                      <Flex alignItems="center" gap="spacing-2">
                        {option.content}
                        {!option.data?.available && <Label theme="warning">{t('notInstalled')}</Label>}
                      </Flex>
                    )}
                    onUpdate={([value]) => {
                      setInstallCheck(undefined)
                      setAgent(agentNames.find((name) => name === value))
                    }}
                  />
                </Flex>
                {!agents.includes(agent) ? (
                  <Flex direction="column" gap="spacing-3">
                    <Flex alignItems="center" justifyContent="space-between" gap="spacing-2" wrap>
                      <Text variant="subheader-2">{t('install', { agent: catalog[agent].label })}</Text>
                      <Link href={catalog[agent].docs} target="_blank" rel="noopener noreferrer">
                        {t('installDocs')} <Icon data={ArrowUpRightFromSquare} size={12} />
                      </Link>
                    </Flex>
                    <Text variant="body-2">{t('runInTerminal')}</Text>
                    <InstallCommand command={catalog[agent].install} />
                    {installCheck === 'done' ? (
                      <Alert theme="warning" message={t('stillMissing', { command: agent })} />
                    ) : (
                      <Text color="secondary">{t('afterInstall')}</Text>
                    )}
                    <Button
                      id="check-install"
                      type="button"
                      view="action"
                      size="xl"
                      width="max"
                      loading={installCheck === 'pending'}
                      onClick={() => {
                        setInstallCheck('pending')
                        send({ type: 'retry' })
                      }}
                    >
                      <Icon data={ArrowRotateRight} />
                      {t('checkInstall')}
                    </Button>
                  </Flex>
                ) : (
                  <>
                    <Flex direction="column" gap="spacing-2">
                      <label htmlFor="cwd">
                        <Text variant="subheader-2">{t('cwd')}</Text>
                      </label>
                      <TextInput
                        id="cwd"
                        size="xl"
                        value={cwd}
                        onUpdate={setCwd}
                        disabled={starting}
                        placeholder={t('tempFolder')}
                        autoComplete="off"
                        hasClear
                        startContent={
                          <span className="folder-icon">
                            <Icon data={Folder} size={16} />
                          </span>
                        }
                      />
                      <Text color="secondary">{t('cwdHint')}</Text>
                    </Flex>
                    <Button
                      id="start"
                      type="submit"
                      view="action"
                      size="xl"
                      width="max"
                      loading={starting}
                    >
                      {t('startAgent', { agent: catalog[agent].label })}
                      <Icon data={ArrowRight} />
                    </Button>
                    <Text color="secondary" variant="caption-2">
                      {t('disclosure')}
                    </Text>
                  </>
                )}
              </Flex>
            </form>
          ) : (
            (notice || disconnected) && (
              <Button
                id="retry"
                size="l"
                onClick={() => {
                  if (disconnected) location.reload()
                  else {
                    setAgents(undefined)
                    setNotice(undefined)
                    send({ type: 'retry' })
                  }
                }}
              >
                {t('reconnect')}
              </Button>
            )
          )}
        </Flex>
      )}
      <main className="terminal g-root g-root_theme_dark" hidden={!session} ref={terminalHost} />
      <Modal
        className="panel-modal"
        open={!!dialog || !!permission}
        aria-labelledby="modal-heading"
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <Flex className="modal-body" direction="column" gap="spacing-4">
          <Flex alignItems="center" gap="spacing-2">
            <Icon data={permission ? Shield : dialog === 'settings' ? Gear : CircleStop} size={20} />
            <Text id="modal-heading" variant="header-1">
              {permission
                ? t('confirmAction')
                : dialog === 'settings'
                  ? t('settings')
                  : t('confirmStop')}
            </Text>
          </Flex>
          {permission ? (
            <>
              <Text id="request" variant="body-2">
                {permission.text}
              </Text>
              <Flex gap="spacing-2">
                <Button id="deny" size="l" width="max" onClick={close}>
                  {t('deny')}
                </Button>
                <Button
                  id="allow"
                  size="l"
                  width="max"
                  view="action"
                  onClick={() => send({ type: 'allow', id: permission.id })}
                >
                  {t('allow')}
                </Button>
              </Flex>
            </>
          ) : dialog === 'settings' && view ? (
            <>
              {(Object.keys(settingsLabels) as (keyof typeof settingsLabels)[]).map((key) => (
                <Switch
                  key={key}
                  id={key}
                  size="l"
                  disabled={!!saving}
                  checked={view.settings[key]}
                  onUpdate={(checked) => {
                    setSaving(key)
                    send({ type: 'settings', change: { [key]: checked } })
                  }}
                >
                  {settingsLabels[key]} {saving === key && <Spin size="xs" />}
                </Switch>
              ))}
              <Card type="container" view="filled" role="group" aria-labelledby="confirmations-heading">
                <Flex direction="column" gap="spacing-3" padding="spacing-3">
                  <Text id="confirmations-heading" variant="subheader-2">
                    {t('confirmations')}
                  </Text>
                  {(['click', 'web_call'] as const).map((key) => (
                    <Switch
                      key={key}
                      id={'confirm-' + key}
                      size="l"
                      disabled={!!saving}
                      checked={view.settings.confirmations[key]}
                      onUpdate={(checked) => {
                        setSaving(key)
                        send({
                          type: 'settings',
                          change: { confirmations: { [key]: checked } },
                        })
                      }}
                    >
                      {key === 'click' ? t('beforeClick') : t('beforeWebCall')}{' '}
                      {saving === key && <Spin size="xs" />}
                    </Switch>
                  ))}
                </Flex>
              </Card>
              <Button id="done" size="l" width="max" onClick={close}>
                {t('done')}
              </Button>
            </>
          ) : dialog === 'stop' && session ? (
            <>
              <Text color="secondary">
                {catalog[session.agent].label} · {session.cwd}
              </Text>
              <Flex gap="spacing-2">
                <Button size="l" width="max" onClick={close}>
                  {t('cancel')}
                </Button>
                <Button
                  size="l"
                  width="max"
                  view="outlined-danger"
                  onClick={() => {
                    setDialog(undefined)
                    send({ type: 'stop' })
                  }}
                >
                  {t('stop')}
                </Button>
              </Flex>
            </>
          ) : null}
        </Flex>
      </Modal>
    </Flex>
  )
}

createRoot(document.getElementById('root')!).render(
  <Provider theme="system">
    <Panel />
  </Provider>,
)
