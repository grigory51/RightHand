import { useState } from 'react'
import { Check, Code, TrashBin, Xmark } from '@gravity-ui/icons'
import { Alert, Button, Dialog, Flex, Icon, SegmentedRadioGroup, Spin, Switch, Text } from '@gravity-ui/uikit'
import type { HostUpdate, View } from '../../api.js'
import { t } from '../../i18n.js'
import type { SavedStyle } from '../../../style.js'
import type { Draft, StyleChange, StyleView } from '../../style-model.js'
import { HostUpdateDialog } from '../HostSetup/HostUpdateDialog.js'
import { StyleExport } from './components/StyleExport/StyleExport.js'
import './StylePanel.css'

type Props = {
  styles?: StyleView
  host?: Extract<View, { type: 'agents' }>
  onRetryBackup: () => void
  running: boolean
  hostUpdate?: HostUpdate
  onCheckHost: (manual: boolean) => void
  pending?: { id: string; change: StyleChange }
  error?: string
  onClearError: () => void
  savedId?: string
  onChange: (id: string, change: StyleChange) => void
}

export function StylePanel({
  styles, host, running, hostUpdate, onCheckHost, onRetryBackup, pending, error, onClearError, savedId, onChange,
}: Props) {
  const [code, setCode] = useState<string>()
  const [deleting, setDeleting] = useState<string>()
  const removing = styles?.saved.find((entry) => entry.id === deleting)
  const draft = styles?.draft
  const saveFor = draft && (draft.scope === 'page'
    ? t('styleSavePage')
    : t('styleSaveFor', { host: new URL(draft.url).host }))
  const busy = pending?.change.action
  const updateHost = <HostUpdateDialog supported={host && !!host.styleBackup} status={hostUpdate} onCheck={onCheckHost} />
  const cancelDelete = () => {
    if (busy === 'remove') return
    setDeleting(undefined)
    if (error) onClearError()
  }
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
      onStylus={host?.styles ? () => onChange(style.id, { action: 'stylus' }) : undefined}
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
            {draft.scope === 'page' && <Text variant="caption-2" color="secondary">{t('stylePage')}</Text>}
            {toggleCode(draft.id)}
            {updateHost}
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
          {renderExport(draft)}
        </>
      ) : (
        <>
          <Flex alignItems="center" gap="spacing-2" wrap>
            <Text className="style-panel__name" variant="subheader-2">{t('styles')}</Text>
            {savedId && <Flex alignItems="center" gap="spacing-1" role="status">
              <Icon data={Check} size={14} />
              <Text color="positive">{t('styleSaved')}</Text>
            </Flex>}
            {updateHost}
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
                    {entry.scope === 'site' ? t('styleSite', { host: new URL(entry.url).host }) : entry.url}
                  </Text>
                </label>
                {toggleCode(entry.id)}
                <Button
                  view="flat" size="m" disabled={!!pending}
                  title={t('styleRemove')} aria-label={t('styleRemove')}
                  onClick={() => {
                    if (error) onClearError()
                    setDeleting(entry.id)
                  }}
                >
                  <Icon data={TrashBin} />
                </Button>
              </Flex>
              {entry.scope !== 'site' && (
                <Flex alignItems="center" justifyContent="space-between" gap="spacing-1" wrap>
                  <Text color="secondary" variant="caption-2">
                    {!entry.matchesPage ? t('styleOtherPath') : entry.scope === 'page' ? t('stylePage') : t('styleSection')}
                  </Text>
                  <Button
                    size="s" view="flat-action" disabled={!!pending}
                    loading={pending?.id === entry.id && busy === 'applySite'}
                    onClick={() => onChange(entry.id, { action: 'applySite' })}
                  >
                    {t('styleApplySite')}
                  </Button>
                </Flex>
              )}
              {renderExport(entry)}
            </Flex>
          ))}
          <Dialog
            open={!!removing} aria-labelledby="delete-style-title" initialFocus="cancel"
            className="style-panel__delete" modalClassName="panel-modal" hasCloseButton={false}
            onOpenChange={(open) => { if (!open) cancelDelete() }}
          >
            <Dialog.Header id="delete-style-title" caption={t('styleDeleteTitle')} />
            <Dialog.Body>
              <Flex direction="column" gap="spacing-1">
                <Text>{removing?.name}</Text>
                <Text color="secondary">{removing?.url}</Text>
                {error && <Text color="danger-heavy" role="alert">{error}</Text>}
              </Flex>
            </Dialog.Body>
            <Dialog.Footer
              textButtonCancel={t('cancel')} textButtonApply={t('styleDelete')}
              propsButtonCancel={{ size: 'm' }} propsButtonApply={{ size: 'm', view: 'outlined-danger' }}
              loading={busy === 'remove'}
              onClickButtonCancel={cancelDelete}
              onClickButtonApply={() => {
                if (removing && !pending) onChange(removing.id, { action: 'remove' })
              }}
            />
          </Dialog>
          {!styles.saved.length && !styles.backup && (
            <Flex direction="column" gap="spacing-1">
              <Text color="secondary">{t('stylesEmpty', { host: new URL(styles.origin).host })}</Text>
              <Text color="secondary" variant="caption-2">{running ? t('styleHint') : t('styleStart')}</Text>
            </Flex>
          )}
        </>
      )}
      {styles?.backup === 'loading' && (
        <Flex gap="spacing-2" alignItems="center" role="status" aria-busy>
          <Spin size="xs" />
          <Text color="secondary">{t('styleBackupLoading')}</Text>
        </Flex>
      )}
      {(styles?.backup === 'failed' || styles?.backup === 'retrying') && (
        <Alert theme="warning" size="s" message={t('styleBackupFailed')}
          actions={<Button size="s" loading={styles.backup === 'retrying'} onClick={onRetryBackup}>
            {t('styleBackupRetry')}
          </Button>}
        />
      )}
      {host && !host.styleBackup && hostUpdate?.state !== 'ready' && !!styles?.saved.length && (
        <Text color="secondary" variant="caption-2">{t('styleBackupUpdate')}</Text>
      )}
      {hostUpdate?.state === 'ready' && running && (
        <Text color="positive" role="status">{t('hostUpdated')}. {t('hostNextSession')}</Text>
      )}
      {error && !removing && <Text color="danger-heavy" role="alert">{error}</Text>}
    </Flex>
  )
}
