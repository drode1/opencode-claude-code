# OpenCode Claude Code OAuth

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly, and it is not affiliated with Anthropic. Using a Claude subscription outside Claude Code may conflict with Anthropic's terms; use it at your own risk.
>
> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими, а также не связан с Anthropic. Использование подписки Claude вне Claude Code может противоречить условиям Anthropic; применяйте на свой риск.

[English](#english) · [Русский](#русский)

## English

`opencode-claude-code` is a server plugin for OpenCode V2 (Rune). It connects a Claude Pro/Max subscription to the built-in `anthropic` provider the same way [oh-my-pi](https://github.com/can1357/oh-my-pi/tree/main/packages/ai) does: OAuth sign-in as Claude Code and requests with the Claude Code CLI fingerprint. Models and their settings come from Rune and its catalog.

### Install

```sh
opencode plugin add 'git+https://github.com/drode1/opencode-claude-code.git#vX.Y.Z'
```

Use a released tag. The command installs the package from the tag and adds the spec to `plugins` in `opencode.json`. A running Rune background service rereads the config and loads the plugin without a restart.

Release tags point at the `opencode-dist` branch: a prebuilt package with `package.json`, `dist/`, `README.md` and `CHANGELOG.md` and no `scripts`, so installing from Git does not run a build.

### Sign in

`/connect` → **Anthropic** → **Claude Pro/Max**. The browser opens `claude.ai`; after you confirm, a `localhost` page reports the connection. If the browser cannot open `localhost`, paste the final redirect URL or a `code#state` value into OpenCode.

**Claude Pro/Max (1-year token)** issues a one-year token with `user:inference user:profile` scopes, like `claude setup-token`. It is not refreshed; sign in again after a year. The regular sign-in refreshes its token itself.

From a terminal:

```sh
opencode auth login anthropic --method claude
```

The connection label is the Claude account email. Sign-in with an Anthropic API key works as before; the plugin does not change those requests.

### What changes in a request

Only `POST /v1/messages` requests of the `anthropic` provider that use a subscription OAuth token:

- Claude Code CLI headers instead of OpenCode ones: `User-Agent: claude-cli/…`, `x-app`, `X-Stainless-*`, turn attribution, the `anthropic-beta` set;
- the first `system` blocks: a billing header with a `cch` signature and the line `You are Claude Code, Anthropic's official CLI for Claude.`;
- a `_` prefix on tool names for the request; it is removed in the response so OpenCode sees its own names;
- `metadata.user_id` and `diagnostics` tied to the OpenCode session;
- the OpenCode line above the `<env>` block is reworded.

If Anthropic requires a newer Claude Code version or rejects a beta, the plugin retries once with a corrected fingerprint.

### Limitations

- The Claude Code fingerprint and Anthropic's rules change. The answer `Third-party apps now draw from your extra usage` means Anthropic recognised a third-party client again.
- Subscription limits, an account pool and fallback are out of scope.

### Development

```sh
npm ci --ignore-scripts
npm test
npm run test:e2e   # needs Rune installed
npm pack --dry-run
```

`test:e2e` runs the plugin in an isolated Rune profile against a fake Anthropic. Spec: [docs/specs/2026-12-11-claude-code-oauth.md](docs/specs/2026-12-11-claude-code-oauth.md).

### License

MIT, see [LICENSE](LICENSE).

## Русский

Серверный плагин `opencode-claude-code` для OpenCode V2 (Rune). Плагин подключает подписку Claude Pro/Max к встроенному провайдеру `anthropic` так же, как это делает [oh-my-pi](https://github.com/can1357/oh-my-pi/tree/main/packages/ai): вход через OAuth Claude Code и запросы с отпечатком Claude Code CLI. Модели и их настройки дают сам Rune и его каталог.

### Установка

```sh
opencode plugin add 'git+https://github.com/drode1/opencode-claude-code.git#vX.Y.Z'
```

Указывайте выпущенный тег. Команда устанавливает пакет из тега и добавляет спецификатор в `plugins` файла `opencode.json`. Запущенный фоновый сервис Rune перечитывает конфиг и загружает плагин без перезапуска.

Теги выпуска указывают на ветку `opencode-dist`: там уже собранный пакет с `package.json`, `dist/`, `README.md` и `CHANGELOG.md` и без `scripts`, поэтому установка из Git не запускает сборку.

### Вход

`/connect` → **Anthropic** → **Claude Pro/Max**. Браузер открывает `claude.ai`, после подтверждения страница `localhost` сообщает о подключении. Если браузер не может открыть `localhost`, вставьте в OpenCode итоговый URL перенаправления или код вида `code#state`.

**Claude Pro/Max (1-year token)** выдаёт токен на год с правами `user:inference user:profile`, как `claude setup-token`. Он не обновляется, через год нужен повторный вход. Обычный вход обновляет токен сам.

Из терминала:

```sh
opencode auth login anthropic --method claude
```

Метка подключения — email аккаунта Claude. Вход по API-ключу Anthropic остаётся как был, такие запросы плагин не меняет.

### Что меняется в запросе

Только запросы `POST /v1/messages` провайдера `anthropic` с OAuth-токеном подписки:

- заголовки Claude Code CLI вместо заголовков OpenCode: `User-Agent: claude-cli/…`, `x-app`, `X-Stainless-*`, атрибуция хода, набор `anthropic-beta`;
- первые блоки `system`: billing header с подписью `cch` и строка `You are Claude Code, Anthropic's official CLI for Claude.`;
- префикс `_` у имён инструментов на время запроса, в ответе он снимается;
- `metadata.user_id` и `diagnostics`, связанные с сессией OpenCode;
- строка OpenCode над блоком `<env>` переформулирована.

Если Anthropic требует более новую версию Claude Code или отклоняет бету, плагин один раз повторяет запрос с исправленным отпечатком.

### Ограничения

- Отпечаток Claude Code и правила Anthropic меняются. Ответ `Third-party apps now draw from your extra usage` означает, что Anthropic снова распознал сторонний клиент.
- Лимиты подписки, пул аккаунтов и fallback не входят в плагин.

### Разработка

```sh
npm ci --ignore-scripts
npm test
npm run test:e2e   # нужен установленный Rune
npm pack --dry-run
```

`test:e2e` запускает плагин в изолированном профиле Rune против поддельного Anthropic. Спецификация: [docs/specs/2026-12-11-claude-code-oauth.md](docs/specs/2026-12-11-claude-code-oauth.md).

### Лицензия

MIT, см. [LICENSE](LICENSE).

## Screenshots / Скриншоты

![В меню OpenCode выбран Claude Pro/Max. Ниже доступны Claude Pro/Max (1-year token) и API key.](docs/screenshots/claude-code-oauth.png)
