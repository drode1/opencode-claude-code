# OpenCode Claude Code OAuth

Серверный плагин `opencode-claude-code` для OpenCode V2 (Rune). Версия пакета: `0.1.0`. Плагин подключает подписку Claude Pro/Max к встроенному провайдеру `anthropic` так же, как это делает [oh-my-pi](https://github.com/can1357/oh-my-pi/tree/main/packages/ai): вход через OAuth Claude Code и запросы с отпечатком Claude Code CLI. Модели и их настройки дают сам Rune и его каталог.

## Установка

```sh
OPENCODE_CONFIG_DIR="$HOME/.config/opencode" "/Applications/OpenCode Dev.app/Contents/Resources/opencode-cli" plugin add 'git+https://github.com/drode1/opencode-claude-code.git#v0.1.0'
```

Команда устанавливает пакет из тега и добавляет спецификатор в `plugins` файла `opencode.json`. Запущенный фоновый сервис Rune перечитывает конфиг и загружает плагин без перезапуска.

## Вход

`/connect` → **Anthropic** → **Claude Pro/Max**. Браузер открывает `claude.ai`, после подтверждения страница `localhost` сообщает о подключении. Если браузер не может открыть `localhost`, вставьте в OpenCode итоговый URL перенаправления или код вида `code#state`.

**Claude Pro/Max (1-year token)** выдаёт токен на год с правами `user:inference user:profile`, как `claude setup-token`. Он не обновляется, через год нужен повторный вход. Обычный вход обновляет токен сам. По наблюдениям OMP Anthropic завершает такую сессию примерно через 30 дней после входа.

**Пример выбора способа входа до авторизации.** AppKit отобразил вывод OpenCode из псевдотерминала (PTY) с подключённым плагином Claude Code OAuth.

![В меню OpenCode выбран Claude Pro/Max. Ниже доступны Claude Pro/Max (1-year token) и API key.](docs/screenshots/claude-code-oauth.png)

Из терминала:

```sh
OPENCODE_CONFIG_DIR="$HOME/.config/opencode" "/Applications/OpenCode Dev.app/Contents/Resources/opencode-cli" auth login anthropic --method claude
```

Метка подключения - email аккаунта Claude. Вход по API-ключу Anthropic остаётся как был, такие запросы плагин не меняет.

## Что меняется в запросе

Только запросы `POST /v1/messages` провайдера `anthropic` с OAuth-токеном подписки:

- заголовки Claude Code CLI вместо заголовков OpenCode: `User-Agent: claude-cli/…`, `x-app`, `X-Stainless-*`, атрибуция хода, набор `anthropic-beta`
- первые блоки `system`: billing header с подписью `cch` и строка `You are Claude Code, Anthropic's official CLI for Claude.`
- префикс `_` у имён инструментов на время запроса. В ответе он снимается, и OpenCode видит свои имена
- `metadata.user_id` и `diagnostics`, связанные с сессией OpenCode
- строка OpenCode над блоком `<env>` переформулирована: в исходном виде Anthropic списывает запрос с extra usage как сторонний.

Если Anthropic требует более новую версию Claude Code или отклоняет бету, плагин один раз повторяет запрос с исправленным отпечатком.

## Ограничения

- Отпечаток Claude Code `2.1.336` и правила Anthropic меняются. Ответ `Third-party apps now draw from your extra usage` означает, что Anthropic снова распознал сторонний клиент.
- Лимиты подписки, пул аккаунтов и fallback не входят в плагин.

## Проверка и пакет

```sh
npm ci --ignore-scripts
npm test
npm run test:e2e   # нужен установленный Rune
npm pack --dry-run
git diff --check
```

`test:e2e` запускает плагин в изолированном профиле Rune против поддельного Anthropic. После merge в `main` Forgejo CI проверяет пакет и публикует ветку `opencode-dist` с `package.json`, `dist/`, `README.md` и `CHANGELOG.md`. Коммит ветки содержит `Source: <SHA main>`.

Тег выпуска `vX.Y.Z` ставится на коммит `opencode-dist`, у которого `Source:` совпадает с проверенным коммитом `main`. Пакет в этой ветке уже собран и не содержит `scripts`, поэтому установка из Git не запускает сборку.

Спецификация: [docs/specs/2026-12-11-claude-code-oauth.md](docs/specs/2026-12-11-claude-code-oauth.md).
