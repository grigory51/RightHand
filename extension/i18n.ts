import { I18N } from '@gravity-ui/i18n'
import { browser } from './api.js'
import en from './locales/en.json' with { type: 'json' }
import ru from './locales/ru.json' with { type: 'json' }

const messages = new I18N({ fallbackLang: 'en', data: { en: { righthand: en }, ru: { righthand: ru } } })
export function setBrowserLanguage() {
  const lang = /^ru(?:[-_]|$)/i.test(browser.i18n.getUILanguage()) ? 'ru' : 'en'
  messages.setLang(lang)
  return lang
}
export const t = messages.keyset<keyof typeof en>('righthand')
