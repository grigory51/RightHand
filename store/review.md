# Подготовка RightHand к проверке в Chrome Web Store

Скачайте [RightHand.zip из последнего релиза](https://github.com/grigory51/RightHand/releases/latest/download/RightHand.zip) и загрузите его в [кабинет Chrome Web Store](https://chrome.google.com/webstore/devconsole). Архив готов к отправке. Распаковывать и собирать его заново не нужно.

Для проверки сборки из конкретного коммита откройте [Actions](https://github.com/grigory51/RightHand/actions) → Chrome Web Store → нужный запуск → Artifacts → RightHand.zip. Внутри сразу лежат файлы расширения, без вложенного ZIP.

Иконка и изображения карточки находятся в отдельном [RightHand-store-assets.zip](https://github.com/grigory51/RightHand/releases/latest/download/RightHand-store-assets.zip). Распакуйте его и выберите нужные изображения в разделе Store listing.

Для карточки используйте [английское описание](listing.en.md) и [русское описание](listing.md). До отправки откройте ссылки без авторизации и убедитесь, что файлы доступны.

| Поле | Ссылка |
|---|---|
| Homepage | [RightHand на GitHub](https://github.com/grigory51/RightHand) |
| Support URL | [GitHub Issues](https://github.com/grigory51/RightHand/issues) |
| Privacy Policy | [Политика с переключением языка](https://github.com/grigory51/RightHand/blob/main/PRIVACY.md) |
| Установка хоста | [Релизы](https://github.com/grigory51/RightHand/releases) |

## Что подготовить до отправки

1. [Зарегистрируйте аккаунт издателя](https://developer.chrome.com/docs/webstore/register), укажите рабочий контакт и проверьте доступ к нему. Название расширения, краткое название и имя издателя — RightHand. Определите, кто отвечает за поддержку и обработку данных.
2. Убедитесь, что на GitHub опубликован релиз с исходниками хоста нужной версии. Сверьте [английскую](../PRIVACY.md) и [русскую](privacy.md) политики с фактической обработкой данных. Проверьте заявления о передаче данных и Limited Use с учётом выбранных CLI, провайдеров и собственных сервисов.
3. Проверьте, что панель **до запуска** явно объясняет, что агент читает активную вкладку, следует за сменой вкладок и может передавать содержимое провайдеру. Сверьте текст с [правилами раскрытия](https://developer.chrome.com/docs/webstore/program-policies/disclosure-requirements) и [Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use). Если нужны отдельное согласие или изменение интерфейса, внесите их до отправки.
4. Для [загрузки в кабинет](https://developer.chrome.com/docs/webstore/publish) выберите готовый `RightHand.zip`. Сверьте версию с релизом. В корне архива должен быть `manifest.json` без поля `key`. Проверьте наличие иконки 128 × 128 и отсутствие файлов локального хоста, данных сессий и секретов.
5. После первой загрузки запишите выданный магазином ID. Проверьте установку хоста именно для этого ID. Внесите готовую команду с настоящим ID и ссылку на точную версию хоста в инструкцию ревьюеру. Повторите проверку на чистом профиле перед отправкой.
6. Проверьте [изображения](https://developer.chrome.com/docs/webstore/images). Русские материалы находятся в [images](images/), английские — в [images/en](images/en/). Нужен хотя бы один настоящий скриншот 1280 × 800 или 640 × 400. Покажите запуск и работу на публичной странице без личных вкладок, путей и переписки. Для промоматериалов предусмотрены размеры 440 × 280 и 1400 × 560.
7. В [карточке магазина](https://developer.chrome.com/docs/webstore/cws-dashboard-listing) проверьте локаль, категорию, описание, стоимость стороннего доступа и ссылки. Укажите условия распространения. В [закрытом разделе Test instructions](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions) обеспечьте проверяемый способ доступа к модели. Если нужен платный аккаунт, подготовьте отдельный тестовый доступ по правилам провайдера. Не публикуйте рабочие токены или персональные учётные данные.

## Поля Privacy practices

### Single purpose

RightHand lets users work with the active web page through their chosen local coding agent in a browser terminal.

### Permission justifications

| Permission | Justification |
|---|---|
| `nativeMessaging` | Connects to the separately installed local host that starts the selected CLI agent and relays terminal input, output and browser tool requests. |
| `sidePanel` | Displays the terminal and approval prompts alongside the page the agent is working with. |
| `contextMenus` | Adds Ask RightHand to the selection menu so users can share highlighted text with their agent. |
| `storage` | Saves local preferences for popup mode, screenshots, other tabs and confirmation prompts for clicks and WebMCP calls. |
| `scripting` | Runs functions packaged with the extension to read page content, select elements, click and interact with WebMCP tools exposed by the site. |
| `debugger` | With user approval, attaches to the active tab for up to 15 minutes to inspect console messages and network events and evaluate JavaScript in the page. |
| `alarms` | Schedules debugger disconnection when the approved DevTools access period expires. |
| `<all_urls>` | Users work across arbitrary sites. RightHand follows the active tab after navigation and uses captureVisibleTab without a new toolbar click on each site. Browser tools target regular HTTP(S) pages. Screenshots are off by default. |

### Data usage

**Использование данных.** Раскройте как минимум содержимое сайтов, веб-активность и сведения о посещении страниц, включая адреса и заголовки. Проверьте категории личных сообщений, персональных данных и данных аутентификации для терминала, страниц, снимков и журналов. Укажите обработку в локальном хосте и возможную передачу выбранным агентом провайдеру модели и другим сервисам. Сверьте каждую отметку с [анкетой](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy), [разъяснениями по данным](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) и опубликованной политикой. Подтверждайте только проверенные утверждения.

### Remote code

The panel, service worker and functions used by chrome.scripting are packaged with the extension. A separately installed native host runs the user's chosen CLI agent. That agent may obtain JavaScript expressions from a remote model. With user approval, RightHand passes these expressions to Runtime.evaluate through chrome.debugger in the active page. Approval lasts up to 15 minutes without a separate prompt per expression. Switching tabs or changing the page URL revokes access. RightHand also lists and invokes WebMCP tools implemented by the active site. The site receives tool arguments and returns results to the agent. WebMCP confirmation is on by default and can be disabled by the user.

Перед отправкой проверьте применимость исключения для Debugger API по [правилам Manifest V3](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements) и [использования API](https://developer.chrome.com/docs/webstore/program-policies/api-use). Оно касается только соответствующего кода и не гарантирует одобрения расширения.

## Test instructions

1. Use Chrome on macOS or Linux, Node.js 22.14+ with npm, and one configured CLI agent on PATH (Codex, Claude Code, Pi or OpenCode). No RightHand account is required.
2. Install the extension under review. Download and extract the source code matching its version from https://github.com/grigory51/RightHand/releases. In the source directory, run `npm ci`, then `npm run setup -- <extension-id>`. Replace the entire placeholder with the ID of the extension under review.
3. Open https://example.com/ and launch RightHand. Choose the agent, leave the working directory blank and start a session. Ask “Use RightHand to read the current page title.” Expect “Example Domain”.
4. Select the heading and paragraph with the element picker, press Enter and ask the agent to read the selection. Expect two items. Ask the agent to click the page link using RightHand. Deny the prompt and verify the page stays open.
5. Ask the agent to evaluate document.title with RightHand. Approve DevTools access and verify the title. Switch tabs and repeat to check that approval is requested again. End the session in the panel.

## Дополнительная проверка перед отправкой

- В режиме выбора снимите отметку повторным кликом, проверьте «Готово» и отмену через Esc. Передайте текст через «Спросить RightHand» и проверьте поле `label` в ответе `get_selection`.
- Отключите только подтверждение кликов и убедитесь, что настройка WebMCP сохранилась. Верните исходное значение.
- Проверьте отказ для `screenshot` и `list_tabs` при выключенных настройках и успешные вызовы после включения. Верните настройки в исходное состояние.
- Закройте и снова откройте панель. Сессия должна сохраниться. После истечения 15 минут доступ DevTools должен запрашиваться заново.
