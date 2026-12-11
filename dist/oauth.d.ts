export declare const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
export declare const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
export declare const TOKEN_URL = "https://api.anthropic.com/v1/oauth/token";
export declare const REFRESH_URL = "https://platform.claude.com/v1/oauth/token";
export declare const BOOTSTRAP_URL = "https://api.anthropic.com/api/claude_cli/bootstrap?entrypoint=cli&model=claude-opus-4-8";
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export interface ClaudeMetadata {
    email?: string;
    accountId?: string;
    orgId?: string;
    orgName?: string;
}
export interface OAuthCredential {
    type: "oauth";
    methodID: string;
    access: string;
    refresh?: string;
    expires: number;
    metadata?: ClaudeMetadata;
}
export interface Method {
    id: string;
    label: string;
    scopes: readonly string[];
    /** One-year grant: the token exchange asks for `expires_in`, and nothing refreshes. */
    longLived: boolean;
}
export declare const METHODS: readonly Method[];
/** OAuth failure; `auth` marks a dead grant that only a new sign-in recovers. */
export declare class OAuthError extends Error {
    status?: number;
    /** OAuth `error` code from the token endpoint, e.g. `invalid_grant`. */
    code?: string;
    auth: boolean;
    constructor(message: string, options?: {
        status?: number;
        code?: string;
        auth?: boolean;
    });
}
export declare function pkce(): {
    verifier: string;
    challenge: string;
};
export declare function authorizeUrl(input: {
    scopes: readonly string[];
    redirectUri: string;
    state: string;
    challenge: string;
}): string;
/** Reads a pasted redirect URL, `code#state`, or a bare code. */
export declare function parsePasted(input: string): {
    code: string;
    state?: string;
};
/** Account and organization reported by Claude Code's CLI bootstrap. */
export declare function fetchBootstrapIdentity(fetchImpl: FetchLike, access: string): Promise<ClaudeMetadata>;
export declare function exchangeCode(input: {
    method: Method;
    code: string;
    state: string;
    verifier: string;
    redirectUri: string;
    fetch: FetchLike;
    now?: () => number;
}): Promise<OAuthCredential>;
export declare function refreshCredential(credential: OAuthCredential, fetchImpl: FetchLike, now?: () => number): Promise<OAuthCredential>;
/** `authorize` for OpenCode's OAuth method registration: browser callback or a pasted redirect. */
export declare function authorizer(method: Method, fetchImpl: FetchLike, port?: number): () => Promise<{
    mode: "auto";
    url: string;
    instructions: string;
    expiresAt: number;
    callback: Promise<OAuthCredential>;
    submit(redirect: string): Promise<void>;
}>;
