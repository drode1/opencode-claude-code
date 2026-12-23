// Claude Code CLI wire fingerprint, mirrored from oh-my-pi `packages/ai`
// (`claude-code-fingerprint.ts`, `anthropic-headers.ts`, `anthropic-identity.ts`).

export const DEFAULT_CLAUDE_CODE_VERSION = "2.1.357";
/** `@anthropic-ai/sdk` version bundled by Claude Code 2.1.357. */
const SDK_VERSION = "0.128.0";
/** `axios` version bundled by Claude Code 2.1.357; its default User-Agent signs the token refresh. */
export const AXIOS_VERSION = "1.15.2";

export const TOOL_PREFIX = "_";
export const BILLING_PREFIX = "x-anthropic-billing-header:";
export const IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
export const OAUTH_BETA = "oauth-2025-04-20";
export const CACHE_DIAGNOSIS_BETA = "cache-diagnosis-2026-04-07";

let adoptedVersion: string | undefined;

export function claudeCodeVersion(): string {
  return adoptedVersion ?? DEFAULT_CLAUDE_CODE_VERSION;
}

function newer(left: string, right: string): boolean {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index]! > b[index]!;
  }
  return false;
}

/**
 * Adopts the minimum version named by a `claude_code_version_too_old` rejection
 * for the rest of the process. True only when it is newer than `sentVersion`,
 * so a repeated rejection at the same version cannot loop.
 */
export function adoptRequiredVersion(message: string, sentVersion: string): boolean {
  if (!message.includes("claude_code_version_too_old")) return false;
  const required = /version (\d+\.\d+\.\d+) or newer is required/i.exec(message)?.[1];
  if (!required || !newer(required, sentVersion)) return false;
  if (!adoptedVersion || newer(required, adoptedVersion)) adoptedVersion = required;
  return true;
}

export function claudeCodeUserAgent(): string {
  return `claude-cli/${claudeCodeVersion()} (external, cli)`;
}

function stainlessOs(platform: string): string {
  switch (platform) {
    case "darwin": return "MacOS";
    case "win32": return "Windows";
    case "linux": return "Linux";
    case "freebsd": return "FreeBSD";
    default: return `Other::${platform}`;
  }
}

function stainlessArch(arch: string): string {
  switch (arch) {
    case "x64": return "x64";
    case "arm64": return "arm64";
    case "ia32": return "x86";
    default: return `other::${arch}`;
  }
}

/** Static headers emitted by Claude Code's CLI runtime. */
export const STAINLESS_HEADERS: Readonly<Record<string, string>> = {
  "X-Stainless-Arch": stainlessArch(process.arch),
  "X-Stainless-Lang": "js",
  "X-Stainless-OS": stainlessOs(process.platform),
  "X-Stainless-Package-Version": SDK_VERSION,
  "X-Stainless-Retry-Count": "0",
  "X-Stainless-Runtime": "node",
  "X-Stainless-Runtime-Version": "v26.12.1",
  "X-Stainless-Timeout": "600",
};

const BUILTIN_TOOLS: Record<string, true> = { web_search: true, code_execution: true, text_editor: true, computer: true };

export function applyToolPrefix(name: string): string {
  return Object.hasOwn(BUILTIN_TOOLS, name.toLowerCase()) ? name : TOOL_PREFIX + name;
}

export function stripToolPrefix(name: string): string {
  return name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name;
}

/** Model facts that select Claude Code's beta profile, per oh-my-pi `rules/classes/anthropic.kdl`. */
export interface ModelSupport {
  perMessageEffort: boolean;
  midConversationToolChanges: boolean;
  turnScopedSystem: boolean;
  thinkingBindingControls: boolean;
}

export function modelSupport(modelID: string): ModelSupport {
  const match = /claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d)(?!\d))?/.exec(modelID);
  const none = { perMessageEffort: false, midConversationToolChanges: false, turnScopedSystem: false, thinkingBindingControls: false };
  if (!match) return none;
  const family = match[1];
  const revision = Number(match[2]) + Number(match[3] ?? 0) / 10;
  const haiku55 = family === "haiku" && revision >= 5.5 && revision < 6;
  switch (family) {
    case "fable":
    case "mythos":
      return {
        perMessageEffort: revision >= 5.1,
        midConversationToolChanges: revision >= 5,
        turnScopedSystem: revision >= 5,
        thinkingBindingControls: family === "fable" && revision >= 5.1,
      };
    case "sonnet":
      return {
        perMessageEffort: revision >= 5.5,
        midConversationToolChanges: revision >= 5.5,
        turnScopedSystem: revision >= 5.5,
        thinkingBindingControls: revision >= 5.5,
      };
    case "opus":
      return {
        perMessageEffort: revision >= 5,
        midConversationToolChanges: revision >= 4.8,
        turnScopedSystem: revision >= 4.8,
        thinkingBindingControls: revision >= 5.5 && revision < 6,
      };
    default:
      return haiku55
        ? { perMessageEffort: true, midConversationToolChanges: true, turnScopedSystem: true, thinkingBindingControls: true }
        : none;
  }
}

export interface BetaProfile {
  /** Tools or thinking: an agent-loop turn. Otherwise a side query (title, summary). */
  agentRequest: boolean;
  thinkingRequest: boolean;
  extendedCacheTtl: boolean;
  support: ModelSupport;
}

/** Claude Code 2.1.357's `anthropic-beta` list, in its order, for an OAuth request. */
export function claudeCodeBetas(profile: BetaProfile): string[] {
  const { agentRequest, support } = profile;
  const thinkingTurn = agentRequest && profile.thinkingRequest;
  const betas = agentRequest ? ["claude-code-20250219"] : [];
  betas.push(OAUTH_BETA, "interleaved-thinking-2025-05-14", "context-management-2025-06-27", "prompt-caching-scope-2026-01-05");
  if (support.perMessageEffort) betas.push("per-turn-control-2026-07-01");
  if (support.midConversationToolChanges) betas.push("mid-conversation-tool-changes-2026-07-01");
  betas.push("tool-provenance-2026-10-26", "thinking-token-count-2026-05-13");
  if (support.turnScopedSystem) betas.push("mid-conversation-system-clear-at-2026-08-21");
  if (!agentRequest) betas.push("claude-code-side-query-2026-09-29", "structured-outputs-2025-12-15");
  if (thinkingTurn) betas.push("effort-2025-11-24");
  if (thinkingTurn && support.thinkingBindingControls) betas.push("thinking-binding-controls-2026-08-01");
  if (profile.extendedCacheTtl) betas.push("extended-cache-ttl-2025-04-11");
  betas.push(CACHE_DIAGNOSIS_BETA);
  if (agentRequest) betas.push("fallback-credit-2026-06-01");
  return betas;
}
