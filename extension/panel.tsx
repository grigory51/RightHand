import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Alert,
  Button,
  Divider,
  Label,
  Link,
  Flex,
  Icon,
  Modal,
  Provider,
  SegmentedRadioGroup,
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
  Brush,
  CircleStop,
  Folder,
  Gear,
  Globe,
  Shield,
  Target,
} from '@gravity-ui/icons'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { browser as chrome, type Session, type Settings, type UI, type View } from './api.js'
import { setBrowserLanguage, t } from './i18n.js'
import { HostSetup } from './components/HostSetup/HostSetup.js'
import { InstallCommand } from './components/InstallCommand/InstallCommand.js'
import { ResumeHostUpdate } from './components/ResumeHostUpdate/ResumeHostUpdate.js'
import { SessionPicker } from './components/SessionPicker/SessionPicker.js'
import { WebMcpBadge } from './components/WebMcpBadge/WebMcpBadge.js'
import { StylePanel } from './components/StylePanel/StylePanel.js'
import { agents as catalog, agentNames, type Agent, type SessionSummary } from '../protocol.js'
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

type Setting = Exclude<keyof Settings, 'confirmations'> | keyof Settings['confirmations']
const settingsLabels: Record<Setting, string> = {
  tabs: t('tabs'),
  screenshots: t('screenshots'),
  popup: t('popup'),
  click: t('beforeClick'),
  web_call: t('beforeWebCall'),
}

function settingValue(settings: Settings, key: Setting) {
  return key === 'click' || key === 'web_call' ? settings.confirmations[key] : settings[key]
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
  const [hostInfo, setHostInfo] = useState<Extract<View, { type: 'agents' }>>()
  const agents = hostInfo?.agents
  const [stylePane, setStylePane] = useState<{ origin?: string; hiddenDraft?: string }>()
  const [styleAction, setStyleAction] = useState<Extract<UI, { type: 'style' }> & {
    done?: boolean; error?: string
  }>()
  const [agent, setAgent] = useState<Agent>()
  const [cwd, setCwd] = useState('')
  const [resume, setResume] = useState<{ id: string; cwd?: string }>()
  const [recent, setRecent] = useState<SessionSummary[] | 'error'>()
  const [listRetry, setListRetry] = useState(0)
  const [session, setSession] = useState<Session>()
  const [dialog, setDialog] = useState<'settings' | 'stop'>()
  const [notice, setNotice] = useState<string>()
  const [starting, setStarting] = useState(false)
  const [installCheck, setInstallCheck] = useState<'pending' | 'done'>()
  const [disconnected, setDisconnected] = useState(false)
  const [hostFailure, setHostFailure] = useState<{
    reason: string
    checking: boolean
    checkedAt?: string
  }>()
  const [saving, setSaving] = useState<{ key: Setting; checked: boolean }>()
  const terminalHost = useRef<HTMLElement>(null)
  const terminal = useRef<Terminal | null>(null)
  const permission = view?.permission
  const draft = view?.styles?.draft
  const styleOpen = !!view && (draft
    ? stylePane?.hiddenDraft !== draft.id
    : !!stylePane && stylePane.origin === view.styles?.origin && !stylePane.hiddenDraft)
  const styleRequest = styleAction?.revision === view?.revision && (!draft || styleAction?.id === draft.id)
    ? styleAction : undefined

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
      setStyleAction(undefined)
    }
    port.onMessage.addListener((message) => {
      switch (message.type) {
        case 'view':
          setView(message)
          setSaving((pending) => pending && settingValue(message.settings, pending.key) !== pending.checked
            ? pending : undefined)
          if (message.permission) setDialog(undefined)
          break
        case 'agents':
          setHostFailure(undefined)
          setHostInfo(message)
          setInstallCheck((state) => (state ? 'done' : undefined))
          setAgent((old) => old ?? message.agents[0] ?? agentNames[0])
          break
        case 'styleResult':
          setStyleAction((previous) => previous?.requestId === message.requestId
            ? { ...previous, done: true, error: message.error } : previous)
          break
        case 'hostDisconnected':
          if (terminal.current) stop()
          setStarting(false)
          setInstallCheck(undefined)
          setHostInfo(undefined)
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
          setNotice(message.error)
          break
        case 'exit':
          stop()
          if (message.code === 0) setResume(undefined)
          setNotice(message.code === 0 ? undefined : t('sessionExit', { code: message.code }))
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
      setSaving(undefined)
      setHostInfo(undefined)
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

  const checkHostUpdate = useCallback((manual: boolean) => {
    connection.current?.postMessage({ type: 'checkHostUpdate', manual })
  }, [])

  const checkSessionHost = useCallback((manual: boolean) => {
    connection.current?.postMessage({ type: 'checkHostUpdate', manual, feature: 'sessionList' })
  }, [])

  const listAgent = resume && !session && !disconnected && agent && hostInfo?.sessionList && agents?.includes(agent)
    ? agent : undefined
  useLayoutEffect(() => {
    setRecent(undefined)
    if (!listAgent) return
    const port = connection.current
    if (!port) {
      setRecent('error')
      return
    }
    const requestId = crypto.randomUUID()
    let active = true
    const timer = setTimeout(() => {
      close()
      setRecent('error')
    }, 12000)
    function receive(message: View) {
      if (message.type !== 'sessions' || message.requestId !== requestId || message.agent !== listAgent) return
      close(false)
      setRecent('sessions' in message ? message.sessions : 'error')
    }
    function close(cancel = true) {
      if (!active) return
      active = false
      clearTimeout(timer)
      port?.onMessage.removeListener(receive)
      if (cancel && port && connection.current === port) port.postMessage({ type: 'cancelSessionList', requestId })
    }
    port.onMessage.addListener(receive)
    port.postMessage({ type: 'listSessions', agent: listAgent, requestId })
    return close
  }, [listAgent, listRetry])

  const checkInstallation = useCallback((manual: boolean) => {
    if (manual) setInstallCheck('pending')
    connection.current?.postMessage({ type: 'retry' })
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
  const settingsOpen = !permission && dialog === 'settings'
  const lastFolder = agent && view?.sessionFolders[agent]
  const resumeId = resume?.id.trim()
  const selectedSession = Array.isArray(recent) ? recent.find(({ id }) => id === resumeId) : undefined
  // Resolve pasted IDs even when the list arrives later. An explicit folder always wins.
  const resumeFolder = resume?.cwd ?? selectedSession?.cwd ?? (agent === 'codex' ? '' : lastFolder ?? '')
  const missingTarget = !!resume && agent === 'opencode' && !resumeFolder.trim() && !resumeId
  const resolvingFolder = !!(listAgent && resumeId && resume?.cwd === undefined && !recent)
  function setting(key: Setting) {
    if (!view) return
    const confirmation = key === 'click' || key === 'web_call'
    const id = confirmation ? 'confirm-' + key : key
    return (
      <Flex className="setting" alignItems="center" gap="spacing-3">
        <label htmlFor={id}>{settingsLabels[key]}</label>
        <Switch
          id={id}
          size="s"
          loading={saving?.key === key}
          disabled={!!saving}
          checked={settingValue(view.settings, key)}
          onUpdate={(checked) => {
            setSaving({ key, checked })
            const change = confirmation ? { confirmations: { [key]: checked } } : { [key]: checked }
            send({ type: 'settings', change })
          }}
        />
      </Flex>
    )
  }
  const problem = disconnected && !hostFailure ? t('disconnected') : view?.toolError?.text || notice
  return (
    <Flex className="panel" direction="column">
      <Flex className="toolbar" gap="spacing-1" alignItems="center">
        <TabIcon key={view?.favIconUrl} src={view?.favIconUrl} />
        <Text id="title" className="tab-title" ellipsis title={view?.title} aria-live="polite">
          {view?.title || t('currentTab')}
        </Text>
        {view?.webMcp && <WebMcpBadge key={view.revision} {...view.webMcp} />}
        <Button
          id="styles"
          size="l"
          view={draft || view?.styles?.saved.some((item) => item.enabled && item.matchesPage) ? 'outlined-success' : 'flat'}
          title={t('styles')}
          aria-label={t('styles')}
          aria-expanded={styleOpen}
          selected={styleOpen}
          disabled={!view || view.picking}
          onClick={() => {
            if (!view) return
            setStylePane(styleOpen && !draft ? undefined : {
              origin: view.styles?.origin, hiddenDraft: styleOpen ? draft?.id : undefined,
            })
            if (styleRequest?.done) setStyleAction(undefined)
            terminal.current?.focus()
          }}
        >
          <Icon data={Brush} />
        </Button>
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
      {view && !view.picking && styleOpen && (
        <StylePanel
          key={draft?.id ?? view.revision}
          styles={view.styles}
          host={hostInfo}
          onRetryBackup={() => send({ type: 'retryStyleBackup' })}
          running={!!session}
          hostUpdate={view.hostUpdate}
          onCheckHost={checkHostUpdate}
          pending={styleRequest?.done ? undefined : styleRequest}
          error={styleRequest?.error}
          onClearError={() => setStyleAction(undefined)}
          savedId={styleRequest?.done && !styleRequest.error && styleRequest.change.action === 'save'
            ? styleRequest.id : undefined}
          onChange={(id, change) => {
            const request = {
              type: 'style', id, change, requestId: crypto.randomUUID(), revision: view.revision,
            } as const
            if (change.action === 'save') setStylePane({ origin: view.styles?.origin })
            if (change.action === 'discard') setStylePane(undefined)
            setStyleAction(request)
            send(request)
            if (change.action !== 'remove') terminal.current?.focus()
          }}
        />
      )}
      {problem && (
        <div className="notice" role="status">
          <Alert
            theme="danger"
            size="s"
            message={problem}
            onClose={disconnected || !agents?.length ? undefined : () => {
              if (view?.toolError) send({ type: 'dismissToolError', id: view.toolError.id })
              else setNotice(undefined)
              terminal.current?.focus()
            }}
          />
        </div>
      )}
      {!session && (
        <Flex className="launch" direction="column" gap="spacing-5">
          {!agents && !notice && !hostFailure && !disconnected && (
            <Flex alignSelf="center" alignItems="center" gap="spacing-2" role="status">
              <Spin size="s" />
              {t('connecting')}
            </Flex>
          )}
          {hostFailure ? (
            <HostSetup {...hostFailure} onRetry={retryHost} />
          ) : agents && agent && !disconnected && !(notice && !agents.length) ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                if (starting || missingTarget || resolvingFolder || !agents.includes(agent) || (resume && !hostInfo.resume)) return
                setStarting(true)
                setNotice(undefined)
                send(resume
                  ? { type: 'resume', agent, cwd: resumeFolder.trim(), id: resumeId || undefined }
                  : { type: 'start', agent, cwd: cwd.trim() })
              }}
            >
              <Flex className="launch-fields" direction="column">
                <SegmentedRadioGroup
                  name="session-mode"
                  size="l"
                  width="max"
                  disabled={starting || installCheck === 'pending'}
                  value={resume ? 'resume' : 'start'}
                  options={[
                    { value: 'start', content: t('newSession') },
                    { value: 'resume', content: t('resume') },
                  ]}
                  onUpdate={(mode) => {
                    setNotice(undefined)
                    setInstallCheck(undefined)
                    setResume(mode === 'resume' ? { id: '' } : undefined)
                  }}
                />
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
                      const selected = agentNames.find((name) => name === value)
                      if (!selected || selected === agent) return
                      setInstallCheck(undefined)
                      setNotice(undefined)
                      setAgent(selected)
                      if (resume) setResume({ id: '' })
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
                      onClick={() => checkInstallation(true)}
                    >
                      <Icon data={ArrowRotateRight} />
                      {t('checkInstall')}
                    </Button>
                  </Flex>
                ) : resume && !hostInfo.resume ? (
                  <ResumeHostUpdate agent={agent} check={installCheck} onCheck={checkInstallation} />
                ) : (
                  <>
                    {resume && (
                      <SessionPicker key={agent} agent={agent} value={resume.id} disabled={starting}
                        supported={!!hostInfo.sessionList} hostUpdate={view?.hostUpdate}
                        results={recent} selected={selectedSession} onRetry={() => setListRetry(listRetry + 1)}
                        onCheckHost={checkSessionHost} onChange={(id, picked) => {
                          setNotice(undefined)
                          setResume(picked ? { id } : { ...resume, id })
                        }}
                      />
                    )}
                    <Flex direction="column" gap="spacing-2">
                      <Flex alignItems="center" justifyContent="space-between" gap="spacing-1" wrap>
                        <label htmlFor="cwd">
                          <Text variant="subheader-2">{t(resume ? 'resumeFolder' : 'cwd')}</Text>
                        </label>
                        {resume && lastFolder && resumeFolder !== lastFolder && (
                          <Button type="button" size="xs" view="flat-action" title={lastFolder}
                            disabled={starting}
                            onClick={() => setResume({ ...resume, cwd: lastFolder })}
                          >
                            {t('lastFolder')}
                          </Button>
                        )}
                      </Flex>
                      <TextInput
                        id="cwd"
                        size="xl"
                        value={resume ? resumeFolder : cwd}
                        onUpdate={(value) => resume ? setResume({ ...resume, cwd: value }) : setCwd(value)}
                        disabled={starting}
                        placeholder={t(!resume ? 'tempFolder' : agent === 'codex' ? 'allFolders' : 'optionalFolder')}
                        autoComplete="off"
                        hasClear
                        startContent={
                          <span className="folder-icon">
                            <Icon data={Folder} size={16} />
                          </span>
                        }
                      />
                      {!resumeId && <Text color="secondary">
                        {t(!resume ? 'cwdHint' : missingTarget ? 'openCodeTarget' : `resumeHint_${agent}`)}
                      </Text>}
                    </Flex>
                    <Button
                      id={resume ? 'resume' : 'start'}
                      type="submit"
                      view="action"
                      size="xl"
                      width="max"
                      disabled={missingTarget || resolvingFolder}
                      loading={starting}
                    >
                      {!resume ? t('startAgent', { agent: catalog[agent].label })
                        : resumeId ? t('resume')
                        : t(agent === 'opencode' ? 'resumeLatest' : 'chooseSession')}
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
                    setHostInfo(undefined)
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
        <Flex
          className={settingsOpen ? 'modal-body settings' : 'modal-body'}
          direction="column"
          gap={settingsOpen ? 'spacing-3' : 'spacing-4'}
        >
          <Flex alignItems="center" gap="spacing-2" justifyContent={settingsOpen ? 'space-between' : 'flex-start'}>
            {!settingsOpen && <Icon data={permission ? Shield : CircleStop} size={20} />}
            <Text id="modal-heading" variant={settingsOpen ? 'subheader-3' : 'header-1'}>
              {permission
                ? t('confirmAction')
                : dialog === 'settings'
                  ? t('settings')
                  : t('confirmStop')}
            </Text>
            {settingsOpen && <Button id="done" size="m" view="flat-action" onClick={close}>{t('done')}</Button>}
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
          ) : settingsOpen && view ? (
            <>
              <Flex direction="column" gap="spacing-1">
                {setting('tabs')}
                {setting('screenshots')}
                {setting('popup')}
              </Flex>
              <Divider />
              <Flex direction="column" gap="spacing-1" role="group" aria-labelledby="confirmations-heading">
                <Text id="confirmations-heading" variant="subheader-1">
                  {t('confirmations')}
                </Text>
                {setting('click')}
                {setting('web_call')}
              </Flex>
            </>
          ) : dialog === 'stop' && session ? (
            <>
              <Text color="secondary">
                {catalog[session.agent].label}{!session.resumed && ' · ' + session.cwd}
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
