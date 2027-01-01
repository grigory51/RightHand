import { useEffect, useState } from 'react'
import { Button, Dialog, Flex, Text } from '@gravity-ui/uikit'
import type { StyleSupport } from '../../../protocol.js'
import type { HostUpdate } from '../../api.js'
import { hostUpdateCommand } from '../../host-install.js'
import { t } from '../../i18n.js'
import { InstallCommand } from '../InstallCommand/InstallCommand.js'
import { useHostCheck } from './useHostCheck.js'
import './HostUpdateDialog.css'

type Props = {
  supported?: StyleSupport
  status?: HostUpdate
  onCheck: (manual: boolean) => void
}

export function HostUpdateDialog({ supported, status, onCheck }: Props) {
  const [open, setOpen] = useState(false)
  const updated = supported === 'crud' || status?.state === 'ready'
  const checking = status?.state === 'checking'
  const required = supported !== undefined && !updated
  const watch = useHostCheck(required && !checking, onCheck)
  useEffect(() => {
    if (required) onCheck(false)
  }, [required, onCheck])
  if (supported === undefined || (updated && !open)) return null

  return (
    <>
      {required && (
        <Button size="s" view="flat-action" onClick={() => setOpen(true)}>{t('updateHost')}</Button>
      )}
      <Dialog
        className="host-update" modalClassName="panel-modal" contentOverflow="auto"
        open={open} onOpenChange={setOpen} aria-labelledby="host-update-title"
      >
        <Dialog.Header id="host-update-title" caption={updated ? t('hostUpdated') : t('updateHost')} />
        <Dialog.Body>
          {updated ? (
            <Text role="status">{supported === 'crud' ? t('hostCurrent') : t('hostNextSession')}</Text>
          ) : (
            <Flex direction="column" gap="spacing-3">
              <Text>{t('hostUpdateCommand')}</Text>
              <InstallCommand command={hostUpdateCommand} onCopied={watch} />
              <div role="status" aria-busy={checking}>
                {status?.state === 'error' ? (
                  <Text color="danger-heavy">{t('hostCheckFailed')} {status.reason}</Text>
                ) : status?.state === 'outdated' ? (
                  <Text color="warning-heavy">
                    {t('hostOutdated')} · {new Date(status.checkedAt).toLocaleTimeString()}
                  </Text>
                ) : (
                  <Text color="secondary">{checking ? t('connecting') : t('hostReturn')}</Text>
                )}
              </div>
            </Flex>
          )}
        </Dialog.Body>
        <Dialog.Footer
          textButtonApply={updated ? t('done') : t('checkConnection')}
          propsButtonApply={{ size: 'm', loading: checking }}
          onClickButtonApply={() => updated ? setOpen(false) : onCheck(true)}
        />
      </Dialog>
    </>
  )
}
