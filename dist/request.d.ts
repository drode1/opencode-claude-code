type Json = Record<string, unknown>;
/** The conversation's last answered agent request, for `cc_prev_req` and `diagnostics`. */
export interface TurnState {
    requestId?: string;
    messageId?: string;
}
export interface BuildInput {
    headers: Headers;
    /** Parsed body OpenCode built; never mutated. */
    body: Json;
    sessionID: string;
    installID: string;
    accountID?: string;
    previous?: TurnState;
    rejectedBetas: ReadonlySet<string>;
}
export interface BuiltRequest {
    headers: Headers;
    body: Uint8Array<ArrayBuffer>;
    /** An agent-loop request whose response feeds the next request's attribution. */
    main: boolean;
    version: string;
}
/** A Messages call authenticated with a Claude subscription token; API-key and other calls pass through. */
export declare function isClaudeOAuthRequest(request: Request): boolean;
/** A v4-shaped UUID derived from `text`, stable for the same input. */
export declare function stableUuid(text: string): string;
/** Writes Claude Code's `cch` attestation over the body that still carries the placeholder. */
export declare function patchCch(body: Uint8Array): Promise<boolean>;
export declare function buildClaudeCodeRequest(input: BuildInput): Promise<BuiltRequest>;
export {};
