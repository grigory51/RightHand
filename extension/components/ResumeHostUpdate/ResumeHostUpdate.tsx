import { Alert, Button, Flex, Text } from '@gravity-ui/uikit'
import type { Agent } from '../../../protocol.js'
import { hostUpdateCommand } from '../../host-install.js'
import { t } from '../../i18n.js'
import { useHostCheck } from '../HostSetup/useHostCheck.js'
import { InstallCommand } from '../InstallCommand/InstallCommand.js'

type Props = {
  agent: Agent
  check?: 'pending' | 'done'
  onCheck: (manual: boolean) => void
}

export function ResumeHostUpdate({ agent, check, onCheck }: Props) {
  const watch = useHostCheck(check !== 'pending', onCheck)
  return (
    <Flex direction="column" gap="spacing-3" aria-busy={check === 'pending'}>
      <Text variant="body-2">{t('resumeUpdateHost')}</Text>
      <InstallCommand command={hostUpdateCommand} onCopied={watch} />
      {check === 'done' && <Alert theme="warning" message={t('hostOutdated')} />}
      <Button type="button" size="xl" width="max" view="action"
        loading={check === 'pending'} onClick={() => onCheck(true)}
      >
        {t('checkConnection')}
      </Button>
      {agent === 'codex' && <Text color="secondary">{t('resumeCodexShortcut')}</Text>}
    </Flex>
  )
}
