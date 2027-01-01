import { Card, ClipboardButton, Flex, Icon, Text } from '@gravity-ui/uikit'
import { Terminal } from '@gravity-ui/icons'
import { t } from '../../i18n.js'
import './InstallCommand.css'

type Props = { command: string; onCopied?: () => void }

export function InstallCommand({ command, onCopied }: Props) {
  return (
    <Card type="container" view="filled">
      <Flex direction="column" padding="spacing-3" gap="spacing-2">
        <Flex alignItems="center" justifyContent="space-between" gap="spacing-1" wrap>
          <Flex alignItems="center" gap="spacing-1">
            <Icon data={Terminal} size={16} />
            <Text color="secondary">{t('terminal')}</Text>
          </Flex>
          <ClipboardButton
            key={command}
            type="button"
            size="s"
            view="normal"
            text={command}
            onCopy={(_, success) => {
              if (success) onCopied?.()
            }}
            tooltipInitialText={t('copyCommand')}
          >
            {t('copy')}
          </ClipboardButton>
        </Flex>
        <code className="install-command">{command}</code>
      </Flex>
    </Card>
  )
}
