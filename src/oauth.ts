// Claude Pro/Max sign-in, as oh-my-pi's `rules/auth/anthropic.kdl`,
// `anthropic-long-lived.kdl` and `registry/oauth/anthropic.ts` declare it.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { AXIOS_VERSION, OAUTH_BETA, claudeCodeVersion } from "./fingerprint.js";

export const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
export const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
export const TOKEN_URL = "https://api.anthropic.com/v1/oauth/token";
export const REFRESH_URL = "https://platform.claude.com/v1/oauth/token";
export const BOOTSTRAP_URL = "https://api.anthropic.com/api/claude_cli/bootstrap?entrypoint=cli&model=claude-opus-4-8";
const CALLBACK_PORT = 54545;
const CALLBACK_PATH = "/callback";
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30 * 1000;
const LOGIN_SCOPES = ["org:create_api_key", "user:profile", "user:inference", "user:sessions:claude_code", "user:mcp_servers", "user:file_upload"];
const LONG_LIVED_SCOPES = ["user:inference", "user:profile"];
const REFRESH_SCOPES = ["user:profile", "user:inference", "user:sessions:claude_code", "user:mcp_servers", "user:file_upload", "user:plugins"];
const ONE_YEAR_SECONDS = 31_536_000;
const INSTRUCTIONS = "Complete login in your browser. If the browser cannot reach this machine, paste the final redirect URL or code#state.";
/**
 * Claude Code calls the token endpoints through axios, and its defaults sign them. Without an explicit
 * User-Agent the host fetch sends `opencode/…`, which the token endpoint answers with 429.
 */
const AXIOS_HEADERS = { accept: "application/json, text/plain, */*", "user-agent": `axios/${AXIOS_VERSION}` };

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

export const METHODS: readonly Method[] = [
  { id: "claude", label: "Claude Pro/Max", scopes: LOGIN_SCOPES, longLived: false },
  { id: "claude-long-lived", label: "Claude Pro/Max (1-year token)", scopes: LONG_LIVED_SCOPES, longLived: true },
];

/** OAuth failure; `auth` marks a dead grant that only a new sign-in recovers. */
export class OAuthError extends Error {
  status?: number;
  /** OAuth `error` code from the token endpoint, e.g. `invalid_grant`. */
  code?: string;
  auth: boolean;
  constructor(message: string, options: { status?: number; code?: string; auth?: boolean } = {}) {
    super(message);
    this.name = "OAuthError";
    this.status = options.status;
    this.code = options.code;
    this.auth = options.auth ?? false;
  }
}

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(96).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizeUrl(input: { scopes: readonly string[]; redirectUri: string; state: string; challenge: string }): string {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: input.redirectUri,
    scope: input.scopes.join(" "),
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    state: input.state,
    code: "true",
  });
  return `${AUTHORIZE_URL}?${params}`;
}

/** Reads a pasted redirect URL, `code#state`, or a bare code. */
export function parsePasted(input: string): { code: string; state?: string } {
  const value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    const code = url.searchParams.get("code");
    if (!code) throw new OAuthError(url.searchParams.get("error") ?? "The pasted URL has no authorization code.");
    return { code, state: url.searchParams.get("state") ?? undefined };
  }
  const hash = value.indexOf("#");
  if (hash >= 0) return { code: value.slice(0, hash), state: value.slice(hash + 1) || undefined };
  if (!value) throw new OAuthError("The authorization code is empty.");
  return { code: value };
}

function sameState(expected: string, actual: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

function page(ok: boolean): string {
  const text = ok ? "Claude is connected. You can return to OpenCode." : "Claude sign-in failed. Return to OpenCode and try again.";
  return `<!doctype html><html><head><meta charset="utf-8"><title>OpenCode · Claude</title></head><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh"><p>${text}</p></body></html>`;
}

async function listen(server: http.Server, port: number, host: string): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.once("error", reject);
  server.listen(port, host, () => {
    server.off("error", reject);
    resolve();
  });
  await promise;
  // A TCP listener always reports an AddressInfo.
  const address = server.address() as AddressInfo;
  return address.port;
}

/** Loopback receiver for the authorization redirect on `localhost`. */
async function startCallback(state: string, port: number) {
  const { promise: code, resolve, reject } = Promise.withResolvers<string>();
  code.catch(() => undefined);
  let done = false;
  const finish = (result: { code: string } | { error: Error }) => {
    if (done) return false;
    done = true;
    if ("code" in result) resolve(result.code);
    else reject(result.error);
    return true;
  };
  const handler: http.RequestListener = (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    // A stray request without this sign-in's state must not end it.
    if (url.pathname !== CALLBACK_PATH || !sameState(state, url.searchParams.get("state") ?? "")) {
      response.writeHead(404).end();
      return;
    }
    const received = url.searchParams.get("code");
    response.writeHead(received ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" });
    response.end(page(!!received));
    finish(received ? { code: received } : { error: new OAuthError(url.searchParams.get("error") ?? "Claude sign-in was denied.") });
  };
  const servers = [http.createServer(handler)];
  let bound: number;
  try {
    bound = await listen(servers[0]!, port, "127.0.0.1");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE") || port === 0) throw error;
    bound = await listen(servers[0]!, 0, "127.0.0.1");
  }
  // Browsers may resolve `localhost` to ::1 first; serve it there too when the stack has it.
  const v6 = http.createServer(handler);
  if (await listen(v6, bound, "::1").then(() => true, () => false)) servers.push(v6);
  const timer = setTimeout(() => finish({ error: new OAuthError("Claude sign-in timed out.") }), LOGIN_TIMEOUT_MS);
  timer.unref();
  code.finally(() => {
    clearTimeout(timer);
    for (const server of servers) server.close();
  }).catch(() => undefined);
  return { redirectUri: `http://localhost:${bound}${CALLBACK_PATH}`, code, finish };
}

/** Token endpoint answer as Claude's OAuth server sends it; fields are checked before use. */
interface TokenBody {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  account?: { uuid?: string; email_address?: string };
  organization?: { uuid?: string; name?: string };
  error?: string | { type?: string; message?: string };
  error_description?: string;
}

interface Token extends TokenBody {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

async function postToken(fetchImpl: FetchLike, url: string, body: Record<string, unknown>, headers: Record<string, string>): Promise<Token> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new OAuthError(`Claude token request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text();
  let data: TokenBody = {};
  try {
    data = JSON.parse(text);
  } catch {
    // Reported below with the status.
  }
  if (!response.ok) {
    const code = typeof data.error === "string" ? data.error : data.error?.type;
    const description = data.error_description ?? (typeof data.error === "object" ? data.error.message : undefined) ?? "";
    // Claude Code ends a login only on `invalid_grant`; a held account can appeal.
    const dead = code === "invalid_grant" && !description.includes("account_on_hold");
    throw new OAuthError(`Claude token request failed (${response.status}${code ? ` ${code}` : ""}).`, { status: response.status, code, auth: dead });
  }
  const { access_token: access, refresh_token: refresh, expires_in: expiresIn } = data;
  if (typeof access !== "string" || typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || (refresh !== undefined && typeof refresh !== "string")) {
    throw new OAuthError("Claude token response is incomplete.");
  }
  return { ...data, access_token: access, refresh_token: refresh, expires_in: expiresIn };
}

function identityFrom(data: TokenBody): ClaudeMetadata {
  return {
    accountId: data.account?.uuid || undefined,
    email: data.account?.email_address || undefined,
    orgId: data.organization?.uuid || undefined,
    orgName: data.organization?.name || undefined,
  };
}

/** Account and organization reported by Claude Code's CLI bootstrap. */
export async function fetchBootstrapIdentity(fetchImpl: FetchLike, access: string): Promise<ClaudeMetadata> {
  const response = await fetchImpl(BOOTSTRAP_URL, {
    headers: {
      accept: "application/json, text/plain, */*",
      authorization: `Bearer ${access}`,
      "content-type": "application/json",
      "user-agent": `claude-code/${claudeCodeVersion()}`,
      "anthropic-beta": OAUTH_BETA,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new OAuthError(`Claude bootstrap failed (${response.status}).`, { status: response.status });
  const data: { oauth_account?: Record<string, string> } = await response.json();
  const account = data.oauth_account ?? {};
  return {
    accountId: account.account_uuid || undefined,
    email: account.account_email || undefined,
    orgId: account.organization_uuid || undefined,
    orgName: account.organization_name || undefined,
  };
}

function compact(metadata: ClaudeMetadata): ClaudeMetadata {
  return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value !== undefined));
}

/** Fills identity the token response left out; a failed bootstrap keeps what is known. */
async function completeIdentity(fetchImpl: FetchLike, access: string, known: ClaudeMetadata, includeOrg: boolean): Promise<ClaudeMetadata> {
  if (known.accountId && known.email && (!includeOrg || known.orgId)) return compact(known);
  const found = await fetchBootstrapIdentity(fetchImpl, access).catch(() => ({} as ClaudeMetadata));
  return compact({
    accountId: known.accountId ?? found.accountId,
    email: known.email ?? found.email,
    orgId: known.orgId ?? (includeOrg ? found.orgId : undefined),
    orgName: known.orgName ?? (includeOrg ? found.orgName : undefined),
  });
}

export async function exchangeCode(input: {
  method: Method;
  code: string;
  state: string;
  verifier: string;
  redirectUri: string;
  fetch: FetchLike;
  now?: () => number;
}): Promise<OAuthCredential> {
  const data = await postToken(input.fetch, TOKEN_URL, {
    grant_type: "authorization_code",
    client_id: CLIENT_ID,
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier,
    state: input.state,
    ...(input.method.longLived && { expires_in: ONE_YEAR_SECONDS }),
  }, AXIOS_HEADERS);
  const metadata = await completeIdentity(input.fetch, data.access_token, identityFrom(data), true);
  return {
    type: "oauth",
    methodID: input.method.id,
    access: data.access_token,
    // The 1-year token never refreshes: its refresh token dies 30 days after login anyway.
    refresh: input.method.longLived ? "" : data.refresh_token ?? "",
    expires: (input.now ?? Date.now)() + data.expires_in * 1000,
    metadata,
  };
}

const REUSE_MS = 60 * 1000;
// Share the rotating grant exchange, never the caller's account metadata.
const renewals = new Map<string, Promise<Token>>();

async function renew(refresh: string, fetchImpl: FetchLike): Promise<Token> {
  const body = { grant_type: "refresh_token", refresh_token: refresh, client_id: CLIENT_ID };
  try {
    return await postToken(fetchImpl, REFRESH_URL, { ...body, scope: REFRESH_SCOPES.join(" ") }, AXIOS_HEADERS);
  } catch (error) {
    // A grant from before one of these scopes falls back to its own (RFC 6749 §6).
    if (!(error instanceof OAuthError) || error.status !== 400 || error.code !== "invalid_scope") throw error;
    return await postToken(fetchImpl, REFRESH_URL, body, AXIOS_HEADERS);
  }
}

export async function refreshCredential(credential: OAuthCredential, fetchImpl: FetchLike, now: () => number = Date.now): Promise<OAuthCredential> {
  if (!credential.refresh) {
    throw new OAuthError("This Claude sign-in cannot be renewed. Sign in to Claude Pro/Max again.", { auth: true });
  }
  let pending = renewals.get(credential.refresh);
  if (!pending) {
    const key = credential.refresh;
    pending = renew(key, fetchImpl).then((token) => {
      // The server has spent `key`; a caller that read it before the host stored the new one must not send it again.
      setTimeout(() => renewals.delete(key), REUSE_MS).unref?.();
      return token;
    }, (error) => {
      renewals.delete(key);
      throw error;
    });
    renewals.set(key, pending);
  }
  const data = await pending;
  const stored = credential.metadata ?? {};
  const fresh = identityFrom(data);
  // The organization is fixed at login; only the account identity may be filled in.
  const metadata = await completeIdentity(fetchImpl, data.access_token, {
    ...stored,
    accountId: stored.accountId ?? fresh.accountId,
    email: stored.email ?? fresh.email,
  }, false);
  return {
    ...credential,
    access: data.access_token,
    refresh: data.refresh_token ?? credential.refresh,
    expires: now() + data.expires_in * 1000,
    metadata,
  };
}

/** `authorize` for OpenCode's OAuth method registration: browser callback or a pasted redirect. */
export function authorizer(method: Method, fetchImpl: FetchLike, port = CALLBACK_PORT) {
  return async () => {
    const state = randomBytes(16).toString("hex");
    const { verifier, challenge } = pkce();
    const callback = await startCallback(state, port);
    const credential = (async () => {
      const code = await callback.code;
      return exchangeCode({ method, code, state, verifier, redirectUri: callback.redirectUri, fetch: fetchImpl });
    })();
    // The host can close the dialog without ever awaiting callback.
    void credential.catch(() => undefined);
    return {
      mode: "auto" as const,
      url: authorizeUrl({ scopes: method.scopes, redirectUri: callback.redirectUri, state, challenge }),
      instructions: INSTRUCTIONS,
      expiresAt: Date.now() + LOGIN_TIMEOUT_MS,
      callback: credential,
      async submit(redirect: string) {
        const pasted = parsePasted(redirect);
        if (!pasted.code || !pasted.state || !sameState(state, pasted.state)) throw new OAuthError("The pasted authorization does not match this sign-in.");
        if (!callback.finish({ code: pasted.code })) throw new OAuthError("This sign-in has already finished.");
      },
    };
  };
}
