import { useEffect, useState } from 'react'
import { ArrowRotateRight, ArrowUpRightFromSquare, Terminal } from '@gravity-ui/icons'
import { Button, Flex, Icon, Link, Text } from '@gravity-ui/uikit'
import { hostCommand, installerSource, localInstaller } from '../../host-install.js'
import { t } from '../../i18n.js'
import { InstallCommand } from '../InstallCommand/InstallCommand.js'

type Props = {
  reason: string
  checking: boolean
  checkedAt?: string
  onRetry: (manual: boolean) => void
}

export function HostSetup({ reason, checking, checkedAt, onRetry }: Props) {
  const forbidden = /forbidden/i.test(reason)
  const missing = /not found/i.test(reason)
  const [watchUntil, setWatchUntil] = useState(0)
  useEffect(() => {
    if (checking) return
    function check() {
      if (!document.hidden) onRetry(false)
    }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    let timer: number | undefined
    if (watchUntil > Date.now() && (missing || forbidden)) {
      timer = window.setInterval(() => {
        if (Date.now() >= watchUntil) setWatchUntil(0)
        else check()
      }, 3000)
    }
    return () => {
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      window.clearInterval(timer)
    }
  }, [checking, watchUntil, missing, forbidden, onRetry])

  const failure = forbidden
    ? t('hostStillForbidden')
    : missing
      ? t('hostStillMissing')
      : t('hostStillUnavailable')
  return (
    <Flex direction="column" gap="spacing-4">
      <Flex alignItems="center" gap="spacing-2">
        <Icon data={Terminal} size={24} />
        <Text variant="header-1">{missing ? t('installHost') : t('reconnectHost')}</Text>
      </Flex>
      <Text variant="body-2">
        {forbidden ? t('hostForbidden') : missing ? t('hostMissing') : t('hostFailed')}
      </Text>
      <Text variant="body-2">{t('hostCommand')}</Text>
      <InstallCommand command={hostCommand} onCopied={() => setWatchUntil(Date.now() + 120000)} />
      <div role="status" aria-busy={checking}>
        <Text color={checkedAt ? 'danger-heavy' : 'secondary'}>
          {checkedAt ? `${failure} · ${checkedAt}` : t('hostReturn')}
        </Text>
      </div>
      <Button
        id="retry"
        size="xl"
        view="action"
        width="max"
        loading={checking}
        onClick={() => onRetry(true)}
      >
        <Icon data={ArrowRotateRight} />
        {checking ? t('connecting') : t('checkConnection')}
      </Button>
      {!localInstaller && (
        <Link
          view="primary"
          href={installerSource}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('viewInstaller')} <Icon data={ArrowUpRightFromSquare} size={12} />
        </Link>
      )}
      <details>
        <summary>{t('hostDetails')}</summary>
        <Text color="secondary">{reason}</Text>
      </details>
    </Flex>
  )
}
