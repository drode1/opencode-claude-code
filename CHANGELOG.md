# Changelog

## [Unreleased]

- Обновил путь к CLI OpenCode Dev в примерах и сквозном тесте.

## [0.1.1] - 2026-12-12

- Короткий id плагина `claude-code` вместо `local.opencode-claude-code`.

## [0.1.0] - 2026-12-11

- Добавил вход Claude Pro/Max и Claude Pro/Max (1-year token) у интеграции Anthropic с обновлением токена как в Claude Code.
- Запросы по OAuth-токену подписки уходят с отпечатком Claude Code CLI: заголовки, беты, billing header с `cch`, префиксы инструментов, `metadata.user_id`.
- Переформулировал строку окружения OpenCode, из-за которой Anthropic списывал запросы с extra usage.
- Добавил повтор запроса при устаревшей версии Claude Code и отклонённых бетах.
