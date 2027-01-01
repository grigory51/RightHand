import { useMemo, useRef, useState } from 'react'
import { ArrowToggle, Button, Flex, Spin, Text, TextInput } from '@gravity-ui/uikit'
import { unstable_Suggest as Suggest } from '@gravity-ui/uikit/unstable'
import type { Agent, SessionSummary } from '../../../protocol.js'
import type { HostUpdate } from '../../api.js'
import { t } from '../../i18n.js'
import { HostUpdateDialog } from '../HostSetup/HostUpdateDialog.js'
import './SessionPicker.css'

type Props = {
  agent: Agent
  value: string
  selected?: SessionSummary
  results?: SessionSummary[] | 'error'
  disabled: boolean
  supported: boolean
  hostUpdate?: HostUpdate
  onCheckHost: (manual: boolean) => void
  onChange: (id: string, picked?: boolean) => void
  onRetry: () => void
}

export function SessionPicker({
  agent, value, selected, results, disabled, supported, hostUpdate, onCheckHost, onChange, onRetry,
}: Props) {
  const [open, setOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const date = useMemo(() => new Intl.DateTimeFormat(document.documentElement.lang, {
    dateStyle: 'medium', timeStyle: 'short',
  }), [])
  const sessions = Array.isArray(results) ? results : []
  const filter = selected ? '' : value.trim().toLowerCase()
  const options = sessions.filter(({ title, id }) =>
    title.toLowerCase().includes(filter) || id.toLowerCase().includes(filter),
  ).map((session) => ({
    value: session.id, content: session.title || t('sessionUntitled'), data: session,
  }))
  const loading = supported && !results
  const details = (item: SessionSummary) => (
    <Text color="secondary" variant="caption-2" ellipsis title={item.id}>
      {date.format(item.updated)} · {item.id.slice(0, agent === 'opencode' ? 12 : 8)}
    </Text>
  )
  return (
    <Flex direction="column" gap="spacing-2">
      <Flex alignItems="center" justifyContent="space-between" gap="spacing-1">
        <label htmlFor="resume-id">
          <Text variant="subheader-2">{t(supported ? 'recentSessions' : 'sessionId')}</Text>
        </label>
        <HostUpdateDialog feature="sessionList" supported={supported} status={hostUpdate} onCheck={onCheckHost} />
        {loading && <Spin size="xs" />}
        {results === 'error' && (
          <Button size="xs" view="flat-action" disabled={disabled} onClick={onRetry}>
            {t('sessionListRetry')}
          </Button>
        )}
      </Flex>
      {supported ? (
        <Suggest
          id="resume-id" size="xl" autoComplete="off" hasClear controlRef={input}
          placeholder={t('findSession')} value={selected ? selected.title || t('sessionUntitled') : value}
          disabled={disabled} controlProps={{ title: selected?.title }}
          onFocus={() => { if (selected) input.current?.select() }}
          open={open && !disabled && results !== 'error'} onOpenChange={setOpen} loading={loading}
          onUpdate={(id) => onChange(id)} onOptionAction={(id) => onChange(id, true)}
          options={options} popupWidth="fit" getOptionHeight={() => 72}
          endContent={
            <Button size="m" view="flat" tabIndex={-1} aria-label={t('recentSessions')} disabled={disabled || results === 'error'}
              onMouseDown={(event) => event.preventDefault()} onClick={() => {
                input.current?.focus()
                setOpen(!open)
              }}
            >
              <ArrowToggle direction={open ? 'top' : 'bottom'} />
            </Button>
          }
          renderOption={({ content, data }) => (
            <Flex direction="column" className="session-picker__option" gap="spacing-1" title={data?.title}>
              <Text variant="body-2" className="session-picker__title">{content}</Text>
              {data && details(data)}
            </Flex>
          )}
          renderEmptyOptions={() => (
            <Flex padding="spacing-3">
              <Text color="secondary">{t(filter ? 'noSessionMatch' : 'noSessions')}</Text>
            </Flex>
          )}
        />
      ) : (
        <TextInput id="resume-id" size="xl" autoComplete="off" hasClear
          value={value} disabled={disabled} onUpdate={(id) => onChange(id)}
          placeholder={agent === 'opencode' ? 'ses_…' : t('resumePicker')}
        />
      )}
      {results === 'error' &&
        <Text color="warning-heavy" role="status">{t('sessionListFailed')}</Text>}
      {selected && details(selected)}
    </Flex>
  )
}
