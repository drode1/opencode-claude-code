# OpenCode Claude Code OAuth

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly, and it is not affiliated with Anthropic. Using a Claude subscription outside Claude Code may conflict with Anthropic's terms; use it at your own risk.

`opencode-claude-code` is a server plugin for OpenCode V2 (OpenCode). It connects a Claude Pro/Max subscription to the built-in `anthropic` provider the same way [oh-my-pi](https://github.com/can1357/oh-my-pi/tree/main/packages/ai) does: OAuth sign-in as Claude Code and requests with the Claude Code CLI fingerprint. Models and their settings come from OpenCode and its catalog.

## Install

```sh
opencode plugin add 'git+ssh://git@github.com/drode1/opencode-claude-code.git#vX.Y.Z'
```

Use a released tag over SSH. The command installs the package from the tag and adds the spec to `plugins` in `opencode.json`. A running OpenCode background service rereads the config and loads the plugin without a restart. Do not clone the repository manually.

Release tags point at the `opencode-dist` branch: a prebuilt package with `package.json`, `dist/`, `README.md` and `CHANGELOG.md` and no `scripts`, so installing from Git does not run a build.

`v1.0.1` and `v1.0.2` are immutable historical source-only tags. Use `v1.0.3` or a later packaged release for installation.

## Rollback

Roll back to an older release by replacing the existing plugin specifier in `opencode.json` with the versioned git+ssh URL, keeping any options on that entry and without adding a duplicate:

```text
git+ssh://git@github.com/drode1/opencode-claude-code.git#vX.Y.Z
```

The running OpenCode service reloads the changed specifier and installs that release from Git. Use the same versioned ref to roll forward later. Do not clone the repository manually or delete the plugin directory.

## Sign in

`/connect` → **Anthropic** → **Claude Pro/Max**. The browser opens `claude.ai`; after you confirm, a `localhost` page reports the connection. If the browser cannot open `localhost`, paste the final redirect URL or a `code#state` value into OpenCode.

**Claude Pro/Max (1-year token)** issues a one-year token with `user:inference user:profile` scopes, like `claude setup-token`. It is not refreshed; sign in again after a year. The regular sign-in refreshes its token itself.

From a terminal:

```sh
opencode auth login anthropic --method claude
```

The connection label is the Claude account email. Sign-in with an Anthropic API key works as before; the plugin does not change those requests.

## What changes in a request

Only `POST /v1/messages` requests of the `anthropic` provider that use a subscription OAuth token:

- Claude Code CLI headers instead of OpenCode ones: `User-Agent: claude-cli/…`, `x-app`, `X-Stainless-*`, turn attribution, the `anthropic-beta` set;
- the first `system` blocks: a billing header with a `cch` signature and the line `You are Claude Code, Anthropic's official CLI for Claude.`;
- a `_` prefix on tool names for the request; it is removed in the response so OpenCode sees its own names;
- `metadata.user_id` and `diagnostics` tied to the OpenCode session;
- the OpenCode line above the `<env>` block is reworded.

If Anthropic requires a newer Claude Code version or rejects a beta, the plugin retries once with a corrected fingerprint.

## Runtime architecture

The deterministic `cch` attestation is implemented in the Rust crate
`rust/claude-code-core` and executed by the packaged
`dist/sidecar/<platform>-<arch>/claude-code-sidecar` binary. The TypeScript
adapter owns only sidecar discovery, line-oriented stdio transport, base64
serialization and the OpenCode hook contract. HTTP, OAuth, JSON request
transformation, SSE response rewriting and retry handling remain in
TypeScript.

The internal sidecar protocol is `v1`:

```text
v1<TAB>patch-cch<TAB><base64(request-body)>
v1<TAB>ok|unchanged<TAB><base64(request-body)>
```

The runtime fails when the sidecar is unavailable; it has no JavaScript
fallback for the Rust operation.

## Limitations

- The Claude Code fingerprint and Anthropic's rules change. The answer `Third-party apps now draw from your extra usage` means Anthropic recognised a third-party client again.
- Subscription limits, an account pool and fallback are out of scope.
- The release workflow builds and uploads one sidecar artifact for each supported target: `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64` and `win32-arm64`. The packaging job verifies every `dist/sidecar/<platform>-<arch>/claude-code-sidecar[.exe]` path is present in the npm archive.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run test:rust
npm run test:rust:clippy
npm run test:e2e   # needs OpenCode installed
npm run package:build
npm pack --ignore-scripts
```

`test:e2e` runs the plugin in an isolated OpenCode profile against a fake Anthropic. Spec: [docs/specs/2026-12-11-claude-code-oauth.md](docs/specs/2026-12-11-claude-code-oauth.md).

## License

MIT, see [LICENSE](LICENSE).

## Screenshots

![OpenCode dialog for connecting Anthropic: Claude Pro/Max is highlighted above Claude Pro/Max (1-year token) and API key](docs/screenshots/claude-code-oauth.png)
