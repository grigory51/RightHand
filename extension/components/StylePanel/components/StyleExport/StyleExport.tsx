import { ArrowDownToLine, ArrowUpRightFromSquare } from '@gravity-ui/icons'
import { Button, ClipboardButton, Flex, Icon, Text } from '@gravity-ui/uikit'
import { t } from '../../../../i18n.js'
import type { SavedStyle } from '../../../../../style.js'
import { userCss, type Draft } from '../../../../style-model.js'
import './StyleExport.css'

type Props = {
  style: Draft | SavedStyle
  disabled: boolean
  loading: boolean
  onStylus?: () => void
}

function download(css: string, filename: string) {
  const link = document.createElement('a')
  link.download = filename
  link.href = URL.createObjectURL(new Blob([css], { type: 'text/css;charset=utf-8' }))
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export function StyleExport({ style, disabled, loading, onStylus }: Props) {
  return (
    <Flex className="style-export" direction="column" gap="spacing-2">
      {'visible' in style && (
        <Text className="style-export__url" title={style.url} color="secondary" ellipsis>{style.url}</Text>
      )}
      <Button size="m" disabled={disabled || !onStylus} loading={loading} onClick={onStylus}>
        {t('styleStylus')} <Icon data={ArrowUpRightFromSquare} />
      </Button>
      <Text color="secondary" variant="caption-2">
        {!onStylus ? t('styleStylusUnavailable') : (
          <>
            {'visible' in style && t('styleStylusPreview') + ' '}
            {t('styleStylusHint')}
            {'enabled' in style && style.enabled && ' ' + t('styleStylusSaved')}
          </>
        )}
      </Text>
      <Flex gap="spacing-2" alignItems="center" wrap>
        <Button size="s" onClick={() => download(style.css, 'RightHand.css')}>
          <Icon data={ArrowDownToLine} /> .css
        </Button>
        <Button size="s" onClick={() => download(userCss(style), 'RightHand.user.css')}>
          <Icon data={ArrowDownToLine} /> .user.css
        </Button>
        <ClipboardButton text={style.css} tooltipInitialText={t('styleCopy')} aria-label={t('styleCopy')} />
      </Flex>
      <Text color="secondary" variant="caption-2">{t('styleFiles')}</Text>
      <pre className="style-export__code">{style.css}</pre>
    </Flex>
  )
}
