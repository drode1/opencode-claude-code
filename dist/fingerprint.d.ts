export declare const DEFAULT_CLAUDE_CODE_VERSION = "2.1.336";
/** `axios` version bundled by Claude Code 2.1.336; its default User-Agent signs the token refresh. */
export declare const AXIOS_VERSION = "1.15.2";
export declare const TOOL_PREFIX = "_";
export declare const BILLING_PREFIX = "x-anthropic-billing-header:";
export declare const IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
export declare const OAUTH_BETA = "oauth-2025-04-20";
export declare const CACHE_DIAGNOSIS_BETA = "cache-diagnosis-2026-04-07";
export declare function claudeCodeVersion(): string;
/**
 * Adopts the minimum version named by a `claude_code_version_too_old` rejection
 * for the rest of the process. True only when it is newer than `sentVersion`,
 * so a repeated rejection at the same version cannot loop.
 */
export declare function adoptRequiredVersion(message: string, sentVersion: string): boolean;
export declare function claudeCodeUserAgent(): string;
/** Static headers emitted by Claude Code's CLI runtime. */
export declare const STAINLESS_HEADERS: Readonly<Record<string, string>>;
export declare function applyToolPrefix(name: string): string;
export declare function stripToolPrefix(name: string): string;
/** Model facts that select Claude Code's beta profile, per oh-my-pi `rules/classes/anthropic.kdl`. */
export interface ModelSupport {
    perMessageEffort: boolean;
    midConversationToolChanges: boolean;
    turnScopedSystem: boolean;
    thinkingBindingControls: boolean;
}
export declare function modelSupport(modelID: string): ModelSupport;
export interface BetaProfile {
    /** Tools or thinking: an agent-loop turn. Otherwise a side query (title, summary). */
    agentRequest: boolean;
    thinkingRequest: boolean;
    extendedCacheTtl: boolean;
    support: ModelSupport;
}
/** Claude Code 2.1.336's `anthropic-beta` list, in its order, for an OAuth request. */
export declare function claudeCodeBetas(profile: BetaProfile): string[];
