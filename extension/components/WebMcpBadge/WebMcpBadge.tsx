import { Button, Flex, Popover, Text } from '@gravity-ui/uikit'
import type { WebMcpSummary } from '../../api.js'
import { t } from '../../i18n.js'
import './WebMcpBadge.css'

export function WebMcpBadge({ count, tools }: WebMcpSummary) {
  return (
    <Popover
      trigger="click"
      placement="bottom"
      aria-label={t('webMcpTools')}
      content={
        <Flex className="webmcp-tools" direction="column" gap="spacing-3" padding="spacing-4">
          <Flex direction="column" gap="spacing-1">
            <Text variant="subheader-2">{t('webMcpTools')}</Text>
            <Text color="secondary">{t('webMcpHint')}</Text>
          </Flex>
          {tools.map(({ name, description }) => (
            <Flex key={name} direction="column" gap="spacing-1">
              <Text variant="subheader-1">{name}</Text>
              {description && <Text color="secondary">{description}</Text>}
            </Flex>
          ))}
          {count > tools.length && <Text color="secondary">+{count - tools.length}</Text>}
        </Flex>
      }
    >
      <Button
        className="webmcp-badge"
        size="s"
        view="outlined-success"
        aria-label={`${t('webMcpTools')} (${count})`}
      >
        WebMCP<span className="webmcp-badge__count"> · {count}</span>
      </Button>
    </Popover>
  )
}
