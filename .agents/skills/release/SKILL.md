---
name: release
description: >-
  Выпускает RightHand по явной команде /release, «релизни» или «выпусти версию».
  Запускает make release, ждёт сборку GitHub Actions по тегу и проверяет скачанный
  RightHand.zip. Для обычной сборки и публикации в Chrome Web Store не применяется.
argument-hint: "[patch|minor|major]"
---

# Релиз RightHand

Используй только в репозитории RightHand. Версии пакета, lock-файла, расширения и MCP совпадают с тегом без префикса `v`. GitHub Actions выпускает релиз при push тега `v*`.

## 1. Определи версию

Допустимы `patch` (по умолчанию), `minor` и `major`. Если пользователь указал точную версию, проверь, что она получается одним из этих шагов от последнего стабильного тега. При несовпадении уточни версию до внесения изменений.

## 2. Проверь рабочее дерево

- Проверь `git status --porcelain`, `git branch --show-current`, `git remote get-url origin` и доступ через `gh repo view`. При незакоммиченных изменениях остановись и перечисли их. Не включай рабочие изменения в версионный коммит.
- Релиз выпускай из `main`. Если пользователь явно поручил слить текущую ветку, запомни её имя, перейди на `main` и выполни `git merge --ff-only "$branch"`. Если fast-forward невозможен или слияние не согласовано, остановись.
- Отправь подготовленные коммиты через `git push origin main`. При расхождении истории остановись. Не используй force push.

## 3. Выпусти версию

Выполни `make release BUMP=patch`, подставив выбранный уровень. Команда проверяет чистое дерево, актуальность main и предыдущей версии, запускает npm version и отправляет версионный коммит и аннотированный тег атомарно. Не правь версию вручную. При ошибке push сначала проверь состояние локального и удалённого тегов. Не запускай повторное повышение версии для той же поставки.

```bash
VERSION=$(git describe --exact-match --match 'v[0-9]*' HEAD)
```

## 4. Дождись GitHub Release

В течение 20 минут проверяй раз в 20 секунд статус запуска по тегу и наличие опубликованного ZIP. Сборка main не подтверждает выпуск.

```bash
gh run list --workflow chrome-web-store.yml --event push --branch "$VERSION" --limit 1 \
  --json databaseId,headSha,status,conclusion,url
gh release view "$VERSION" --json isDraft,assets,url \
  --jq 'select(.isDraft == false and any(.assets[]; .name == "RightHand.zip")) | .url'
```

При ошибке CI проверь `gh run view <id> --log-failed`, сообщи причину и ссылку на запуск. При таймауте сообщи последний статус. Для исправленного временного сбоя перезапускай упавшую сборку того же тега. Не сообщай об успехе до проверки.

## 5. Проверь файлы и сообщи результат

Скачай `RightHand.zip` из релиза во временную папку. Проверь `unzip -tq`, наличие `manifest.json` в корне, версию `${VERSION#v}` без поля `key`. Убедись, что в **Source code (zip)** того же тега есть `package.json`, `package-lock.json`, `install.mjs`, `host/native.ts` и `host/instructions.md`. У дистрибутива расширения один отдельный ZIP. Материалы издателя остаются локально.

Если доступен `terminal-notifier`, выполни `terminal-notifier -title RightHand -message "$VERSION опубликован"`. На macOS без него подойдёт `osascript -e "display notification \"$VERSION опубликован\" with title \"RightHand\""`. Иначе достаточно сообщения в чате. Дай ссылку на релиз и прямые ссылки на расширение и исходники хоста.
