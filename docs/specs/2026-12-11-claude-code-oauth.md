# Спецификация: подписка Claude Pro/Max в OpenCode

**Репозиторий:** `/Users/remezov/Documents/projects/personal-dev/omp/plugins/opencode-claude-code`
**Среда:** TypeScript, `tsc`, `node --test`, без runtime-зависимостей. Серверный плагин OpenCode V2.
**Образец:** `packages/ai` в [oh-my-pi](https://github.com/can1357/oh-my-pi/tree/main/packages/ai), ревизия `f672d662`: `registry/oauth/anthropic.ts`, `catalog/src/compat/rules/auth/anthropic*.kdl`, `providers/anthropic-headers.ts`, `providers/claude-code-fingerprint.ts`, `providers/claude-code-turn.ts`, `providers/anthropic-identity.ts`, `providers/anthropic.ts` (billing header, `cch`, префикс инструментов).

## Контекст и цель

В OpenCode интеграция `anthropic` предлагает только API-ключ и `ANTHROPIC_API_KEY`. OMP подключается к подписке Claude Pro/Max через OAuth Claude Code и отправляет запросы с отпечатком Claude Code CLI. Плагин даёт то же в OpenCode: вход `/connect` → **Anthropic** → **Claude Pro/Max** и запросы встроенного провайдера `anthropic` по OAuth-токену в формате Claude Code.

Проверено на OpenCode `0.0.0-dev-1434` изолированным профилем:

- `editor.method.update` добавляет OAuth-метод к встроенной интеграции `anthropic`. После входа провайдер `anthropic` активен со всеми моделями каталога.
- Для OAuth-учётных данных хост сам ставит `Authorization: Bearer <access>`, `anthropic-version` и `?beta=true`, без `x-api-key`.
- Хук `http.request` получает собранный `Request`. Замена `event.request` и `event.response` допустима. Хост добавляет `x-opencode-*` и `x-session-*`, `User-Agent: opencode/...`, свои беты, а в теле до четырёх `cache_control`.

**Не-цели:** провайдер или каталог моделей (их даёт OpenCode), учёт лимитов подписки, пул и ротация аккаунтов, server-side fallback, threads, compaction, keepalive кэша, Foundry, Bedrock и Vertex, изменение запросов по API-ключу.

## Вход

Два OAuth-метода у интеграции `anthropic`, как `anthropic.kdl` и `anthropic-long-lived.kdl`:

| Метод | Метка | Scopes | Обновление |
|---|---|---|---|
| `claude` | Claude Pro/Max | `org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload` | refresh token |
| `claude-long-lived` | Claude Pro/Max (1-year token) | `user:inference user:profile`, в обмене `expires_in: 31536000` | нет, повторный вход |

1. PKCE S256, verifier из 96 случайных байт в base64url, state из 16 байт в hex. Публичный client id `9d1c250a-e61b-44d9-88ed-5944d1962f5e`.
2. `https://claude.ai/oauth/authorize` с `code=true`, `response_type=code`, `redirect_uri=http://localhost:<port>/callback`. Порт `54545`. Если он занят, берётся свободный.
3. Режим `auto`: loopback-сервер принимает `code` и сверяет `state`. `submit` принимает вставленный URL перенаправления, `code#state` или код. `state` из фрагмента сверяется так же.
4. Обмен: `POST https://api.anthropic.com/v1/oauth/token`, JSON `grant_type=authorization_code, client_id, code, redirect_uri, code_verifier, state`, заголовки axios Claude Code (`Accept: application/json, text/plain, */*`, `User-Agent: axios/1.15.2`). Отличие от OMP: fetch хоста OpenCode подставляет `User-Agent: opencode/…`, и токен-эндпоинт отвечает на него `429 rate_limit_error`. Это воспроизведено на живом входе и curl.
5. Учётные данные: `access`, `refresh`, `expires = now + expires_in·1000`, в `metadata` - `email`, `accountId`, `orgId`, `orgName` из `account.*`/`organization.*`. Если их нет, `GET https://api.anthropic.com/api/claude_cli/bootstrap?entrypoint=cli&model=claude-opus-4-8` (`User-Agent: claude-code/<version>`, `anthropic-beta: oauth-2025-04-20`). Ошибка bootstrap вход не отменяет.
6. Обновление: `POST https://platform.claude.com/v1/oauth/token`, JSON `grant_type=refresh_token, refresh_token, client_id, scope` со scopes обновления (`user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload user:plugins`), заголовки `Accept: application/json, text/plain, */*` и `User-Agent: axios/1.15.2`. При `400 invalid_scope` повтор без `scope`. Неротированный refresh token сохраняется, организация не перезаписывается. Без refresh token (1-year) - ошибка с просьбой войти заново.
7. Метка подключения - email.

## Запрос

Хуки `http.request` и `http.response` с `providerID: "anthropic"`. Меняется только запрос с `Authorization: Bearer sk-ant-oat…` к `/v1/messages`. Запросы по API-ключу и другие пути проходят без изменений.

**Заголовки** (как OAuth-ветка `buildAnthropicHeaders`):

- удаляются `x-api-key`, `x-opencode-*`, `x-session-affinity`, `x-session-id`
- `Accept: application/json`, `Content-Type: application/json`, `User-Agent: claude-cli/<version> (external, cli)`, `x-app: cli`, `anthropic-dangerous-direct-browser-access: true`, `anthropic-version: 2023-06-01`, `X-Stainless-*` Claude Code, `X-Claude-Code-Session-Id`
- `anthropic-beta`: профиль `buildClaudeCodeBetas`, затем беты хоста без повторов, `context-1m` не добавляется
- атрибуция хода: `x-claude-1p-request-class`, `x-claude-code-request-class`, `x-claude-code-prompt-id`, `x-claude-code-sandy-plover`, `x-client-request-id`.

Запрос агента - есть инструменты или включено мышление. Иначе побочный запрос (заголовок сессии и подобное).

**Тело:**

- `system` = `[billing, identity, …system хоста]`. Billing: `x-anthropic-billing-header: cc_version=<version>.<sha256("59cf53e54c78"+k+version)[:3]>; cc_entrypoint=cli; cch=00000;` и поля хода, где `k` - символы 4, 7, 20 текста первого пользовательского сообщения. Identity: `You are Claude Code, Anthropic's official CLI for Claude.` с `cache_control`, только если в теле меньше четырёх точек кэша.
- Строка OpenCode `Here is some useful information about the environment you are running in:` над блоком `<env>` заменяется на `Environment details:`. Отличие от OMP, у которого такого текста нет: с ней Anthropic отвечает `400 Third-party apps now draw from your extra usage`. Найдено бисекцией живого запроса. Остальной промпт OpenCode, включая слово OpenCode, проходит.
- Имена пользовательских инструментов получают префикс `_` в `tools`, `tool_choice` и `tool_use` истории. Встроенные `web_search`, `code_execution`, `text_editor`, `computer` не меняются.
- `metadata.user_id` = JSON `{device_id, account_uuid?, session_id}`. `device_id` - sha256 от постоянного install id плагина и аккаунта, `session_id` - UUID из ID сессии OpenCode.
- `diagnostics.previous_message_id` для запросов агента: `msg_…` последнего ответа этой сессии или `null`.
- `cch`: XXH64 тела с заглушкой, seed `0x4d659218e32a3268`, младшие 20 бит в пяти hex-символах. Заглушка ищется только в первом блоке `system`.

**Версия Claude Code:** `2.1.357`. На `400 claude_code_version_too_old` плагин принимает требуемую версию до конца процесса и один раз повторяет запрос.

## Ответ

- В SSE `content_block_start` с `tool_use` и в JSON-ответе префикс `_` снимается, чтобы OpenCode вызвал свой инструмент. Остальные строки идут без разбора.
- Из ответа агента запоминаются `request-id` и `message.id` для `cc_prev_req` и `diagnostics` следующего запроса сессии.
- На `400 Unexpected value(s) … for the anthropic-beta header` названные беты, кроме `oauth-2025-04-20`, исключаются до конца процесса, запрос повторяется один раз.

## Приёмка

1. `npm test`: PKCE и URL авторизации, `submit` с URL и `code#state`, обмен и обновление (включая `invalid_scope` и 1-year), заголовки и беты, billing и `cch` по эталонным векторам XXH64, префикс в запросе и снятие в SSE/JSON, пропуск API-ключа, повтор по версии и бете.
2. E2E в изолированном OpenCode с поддельным Anthropic (`npm run test:e2e`): вход через плагин выдаёт URL Claude, импортированный OAuth-токен проходит `opencode run`, сервер видит отпечаток Claude Code, инструмент вызывается по имени без префикса.
3. Живая проверка на подписке оператора: вход в изолированном профиле и ответ модели.
4. `npm pack --dry-run`, `git diff --check`, CI Forgejo публикует `opencode-dist`.
