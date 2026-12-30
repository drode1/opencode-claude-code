# OpenCode Claude Code OAuth

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими, а также не связан с Anthropic. Использование подписки Claude вне Claude Code может противоречить условиям Anthropic; применяйте на свой риск.

Серверный плагин `opencode-claude-code` для OpenCode V2 (OpenCode). Плагин подключает подписку Claude Pro/Max к встроенному провайдеру `anthropic` так же, как это делает [oh-my-pi](https://github.com/can1357/oh-my-pi/tree/main/packages/ai): вход через OAuth Claude Code и запросы с отпечатком Claude Code CLI. Модели и их настройки дают сам OpenCode и его каталог.

## Установка

```sh
opencode plugin add 'git+ssh://git@github.com/drode1/opencode-claude-code.git#vX.Y.Z'
```

Указывайте выпущенный тег по SSH. Команда устанавливает пакет из тега и добавляет спецификатор в `plugins` файла `opencode.json`. Запущенный фоновый сервис OpenCode перечитывает конфиг и загружает плагин без перезапуска. Не клонируйте репозиторий вручную.

Теги выпуска указывают на ветку `opencode-dist`: там уже собранный пакет с `package.json`, `dist/`, `README.md` и `CHANGELOG.md` и без `scripts`, поэтому установка из Git не запускает сборку.

## Откат

Чтобы откатиться на предыдущий выпуск, замените спецификатор существующего плагина в `opencode.json` на версионный git+ssh URL, сохранив параметры записи и не добавляя дубль:

```text
git+ssh://git@github.com/drode1/opencode-claude-code.git#vX.Y.Z
```

Запущенный сервис OpenCode перечитывает изменённый спецификатор и устанавливает указанный выпуск из Git. Для возврата вперёд используйте новый версионный тег. Не клонируйте репозиторий вручную и не удаляйте каталог плагина.

## Вход

`/connect` → **Anthropic** → **Claude Pro/Max**. Браузер открывает `claude.ai`, после подтверждения страница `localhost` сообщает о подключении. Если браузер не может открыть `localhost`, вставьте в OpenCode итоговый URL перенаправления или код вида `code#state`.

**Claude Pro/Max (1-year token)** выдаёт токен на год с правами `user:inference user:profile`, как `claude setup-token`. Он не обновляется, через год нужен повторный вход. Обычный вход обновляет токен сам.

Из терминала:

```sh
opencode auth login anthropic --method claude
```

Метка подключения — email аккаунта Claude. Вход по API-ключу Anthropic остаётся как был, такие запросы плагин не меняет.

## Что меняется в запросе

Только запросы `POST /v1/messages` провайдера `anthropic` с OAuth-токеном подписки:

- заголовки Claude Code CLI вместо заголовков OpenCode: `User-Agent: claude-cli/…`, `x-app`, `X-Stainless-*`, атрибуция хода, набор `anthropic-beta`;
- первые блоки `system`: billing header с подписью `cch` и строка `You are Claude Code, Anthropic's official CLI for Claude.`;
- префикс `_` у имён инструментов на время запроса, в ответе он снимается;
- `metadata.user_id` и `diagnostics`, связанные с сессией OpenCode;
- строка OpenCode над блоком `<env>` переформулирована.

Если Anthropic требует более новую версию Claude Code или отклоняет бету, плагин один раз повторяет запрос с исправленным отпечатком.

## Архитектура runtime

Детерминированная подпись `cch` реализована в Rust crate
`rust/claude-code-core` и выполняется упакованным бинарником
`dist/sidecar/<platform>-<arch>/claude-code-sidecar`. TypeScript-адаптер
отвечает только за поиск sidecar, построчный stdio-транспорт, сериализацию в
base64 и контракт hook OpenCode. HTTP, OAuth, преобразование JSON-запросов,
переписывание SSE-ответов и retry остаются в TypeScript.

Внутренний протокол sidecar имеет версию `v1`:

```text
v1<TAB>patch-cch<TAB><base64(request-body)>
v1<TAB>ok|unchanged<TAB><base64(request-body)>
```

Если sidecar недоступен, runtime завершается с ошибкой; JavaScript fallback
для Rust-операции отсутствует.

## Ограничения

- Отпечаток Claude Code и правила Anthropic меняются. Ответ `Third-party apps now draw from your extra usage` означает, что Anthropic снова распознал сторонний клиент.
- Лимиты подписки, пул аккаунтов и fallback не входят в плагин.
- Release workflow собирает и загружает отдельный sidecar-артефакт для каждой поддерживаемой цели: `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64` и `win32-arm64`. Шаг упаковки проверяет наличие каждого пути `dist/sidecar/<platform>-<arch>/claude-code-sidecar[.exe]` в npm-архиве.

## Разработка

```sh
npm ci --ignore-scripts
npm test
npm run test:rust
npm run test:rust:clippy
npm run test:e2e   # нужен установленный OpenCode
npm run package:build
npm pack --ignore-scripts
```

`test:e2e` запускает плагин в изолированном профиле OpenCode против поддельного Anthropic. Спецификация: [docs/specs/2026-12-11-claude-code-oauth.md](docs/specs/2026-12-11-claude-code-oauth.md).

## Лицензия

MIT, см. [LICENSE](LICENSE).

## Скриншоты

![Диалог подключения Anthropic в OpenCode: выделен Claude Pro/Max, ниже доступны Claude Pro/Max (1-year token) и API key.](docs/screenshots/claude-code-oauth.png)
