# RightHand

Ваш привычный агент — справа в браузере

[![Последний релиз](https://img.shields.io/github/v/release/grigory51/RightHand?label=release)](https://github.com/grigory51/RightHand/releases/latest)
[![Сборка](https://github.com/grigory51/RightHand/actions/workflows/chrome-web-store.yml/badge.svg)](https://github.com/grigory51/RightHand/actions/workflows/chrome-web-store.yml)
![macOS и Linux](https://img.shields.io/badge/macOS_%C2%B7_Linux-343b44)
![Chrome и Яндекс Браузер](https://img.shields.io/badge/Chrome_%C2%B7_Яндекс_Браузер-24776c)

Откройте **Codex, Claude Code, Pi или OpenCode** рядом с сайтом. Агент читает активную страницу, сравнивает выбранные фрагменты и переходит по ссылкам. При смене вкладки он переключается вместе с вами.

![Пример работы RightHand. Справа Codex объясняет ошибку из лога сборки слева.](docs/righthand.png)

## Установка

Понадобятся Node.js 22.14+ с npm и хотя бы один авторизованный агент. Его команда (`codex`, `claude`, `pi` или `opencode`) должна быть доступна в `PATH` терминала.

1. [Скачайте RightHand.zip](https://github.com/grigory51/RightHand/releases/latest/download/RightHand.zip) и распакуйте в постоянную папку.
2. Откройте `chrome://extensions` или `browser://extensions`. Включите режим разработчика, нажмите **Загрузить распакованное расширение** и выберите папку с `manifest.json`. Скопируйте ID этой копии RightHand.
3. Для локального хоста скачайте **Source code (zip)** из [того же релиза](https://github.com/grigory51/RightHand/releases). Распакуйте в другую постоянную папку и откройте терминал в каталоге с `package.json`.
4. Выполните команды, заменив `<extension-id>` целиком, включая скобки, на скопированный ID.

```sh
npm ci
npm run setup -- <extension-id>
```

Оставьте обе папки на месте. Браузер сам запустит хост.

## Первый запрос

Откройте сайт, нажмите RightHand, выберите агента и нажмите **Запустить**. Попробуйте спросить «О чём эта страница?» или выберите два фрагмента прицелом и попросите «Сравни их».

**Агент может передать содержимое страницы провайдеру модели.** Закрытие панели сохраняет сессию. Чтобы остановить агента, нажмите **Завершить сессию**.

[Поддержка](https://github.com/grigory51/RightHand/issues) · [Конфиденциальность](store/privacy.md) · [Privacy policy](PRIVACY.md)
