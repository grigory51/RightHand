import { useState } from 'react'
import { Check, Code, TrashBin, Xmark } from '@gravity-ui/icons'
import { Button, Flex, Icon, SegmentedRadioGroup, Switch, Text } from '@gravity-ui/uikit'
import { hostCommand } from '../../host-install.js'
import { t } from '../../i18n.js'
import type { Draft, SavedStyle, StyleChange, StyleView } from '../../style-model.js'
import { InstallCommand } from '../InstallCommand/InstallCommand.js'
import { StyleExport } from './components/StyleExport/StyleExport.js'
import './StylePanel.css'

type Props = {
  styles?: StyleView
  supported?: boolean
  running: boolean
  checking: boolean
  onReconnect: () => void
  pending?: { id: string; change: StyleChange }
  error?: string
  savedId?: string
  onChange: (id: string, change: StyleChange) => void
}

export function StylePanel({
  styles, supported, running, checking, onReconnect, pending, error, savedId, onChange,
}: Props) {
  const [code, setCode] = useState<string>()
  const [deleting, setDeleting] = useState<string>()
  const draft = styles?.draft
  const saveFor = draft && t('styleSaveFor', { host: new URL(draft.url).host })
  const busy = pending?.change.action
  const toggleCode = (id: string) => (
    <Button
      view="flat" size="m" title={t('styleCode')} aria-label={t('styleCode')}
      aria-expanded={code === id} selected={code === id} disabled={!!pending}
      onClick={() => setCode(code === id ? undefined : id)}
    >
      <Icon data={Code} />
    </Button>
  )
  const renderExport = (style: Draft | SavedStyle) => code === style.id && (
    <StyleExport
      style={style}
      disabled={!!pending} loading={pending?.id === style.id && busy === 'stylus'}
      onStylus={supported ? () => onChange(style.id, { action: 'stylus' }) : undefined}
    />
  )
  return (
    <Flex className="style-panel" direction="column" gap="spacing-2" role="region" aria-label={t('styles')}>
      {!styles ? <Text color="secondary">{t('openPage')}</Text> : draft ? (
        <>
          <Flex className="style-panel__heading" alignItems="center" gap="spacing-1">
            <Text className="style-panel__name" variant="subheader-1" title={draft.name} ellipsis>
              {draft.name}
            </Text>
            {toggleCode(draft.id)}
          </Flex>
          <Flex className="style-panel__actions" alignItems="center" gap="spacing-2">
            <SegmentedRadioGroup
              name="style-comparison"
              size="m"
              value={draft.visible ? 'after' : 'before'}
              disabled={!!pending}
              onUpdate={(value) => onChange(draft.id, { action: 'compare', visible: value === 'after' })}
              options={[
                { value: 'before', content: t('styleBefore') },
                { value: 'after', content: t('styleAfter') },
              ]}
            />
            <Button
              className="style-panel__save" view="action" disabled={!!pending || !draft.visible}
              title={saveFor} loading={busy === 'save'}
              onClick={() => onChange(draft.id, { action: 'save' })}
            >
              {t('styleSave')}
            </Button>
            <Button
              view="flat" title={t('styleDiscard')} aria-label={t('styleDiscard')}
              onClick={() => onChange(draft.id, { action: 'discard' })}
              disabled={!!pending} loading={busy === 'discard' || busy === 'compare'}
            >
              <Icon data={Xmark} />
            </Button>
          </Flex>
          {draft.requested && (
            <Text variant="caption-2" color="secondary" role="status">
              {saveFor}
            </Text>
          )}
          {renderExport(draft)}
        </>
      ) : (
        <>
          <Flex alignItems="center" gap="spacing-2">
            <Text variant="subheader-2">{t('styles')}</Text>
            {savedId && <Flex alignItems="center" gap="spacing-1" role="status">
              <Icon data={Check} size={14} />
              <Text color="positive">{t('styleSaved')}</Text>
            </Flex>}
          </Flex>
          {styles.saved.slice().reverse().map((entry) => (
            <Flex key={entry.id} direction="column" gap="spacing-1">
              <Flex alignItems="center" gap="spacing-1">
                <Switch
                  id={'style-' + entry.id} checked={entry.enabled}
                  loading={pending?.id === entry.id && busy === 'toggle'} disabled={!!pending}
                  onUpdate={(enabled) => onChange(entry.id, { action: 'toggle', enabled })}
                />
                <label className="style-panel__name" htmlFor={'style-' + entry.id} title={entry.name}>
                  <Text ellipsis>{entry.name}</Text>
                  <Text color="secondary" variant="caption-2" ellipsis title={entry.url}>
                    {entry.url}
                  </Text>
                </label>
                {toggleCode(entry.id)}
                <Button
                  view="flat" size="m" disabled={!!pending}
                  title={t('styleRemove')} aria-label={t('styleRemove')}
                  onClick={() => setDeleting(deleting === entry.id ? undefined : entry.id)}
                >
                  <Icon data={TrashBin} />
                </Button>
              </Flex>
              {deleting === entry.id && (
                <Flex gap="spacing-2" justifyContent="flex-end">
                  <Button size="s" disabled={!!pending} onClick={() => setDeleting(undefined)}>
                    {t('cancel')}
                  </Button>
                  <Button
                    size="s" view="outlined-danger" disabled={!!pending}
                    loading={pending?.id === entry.id && busy === 'remove'}
                    onClick={() => onChange(entry.id, { action: 'remove' })}
                  >
                    {t('styleRemove')}
                  </Button>
                </Flex>
              )}
              {renderExport(entry)}
            </Flex>
          ))}
          {supported === false ? (
            <>
              <Text color="secondary">{t('styleUpdateHost')}</Text>
              <InstallCommand command={hostCommand} />
              {!running && (
                <Button loading={checking} onClick={onReconnect}>{t('checkConnection')}</Button>
              )}
            </>
          ) : !styles.saved.length && (
            <Text color="secondary">{running ? t('styleHint') : t('styleStart')}</Text>
          )}
        </>
      )}
      {error && <Text color="danger-heavy" role="alert">{error}</Text>}
    </Flex>
  )
}
