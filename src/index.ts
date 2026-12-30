import { randomUUID } from "node:crypto";
import { adoptRequiredVersion } from "./fingerprint.js";
import { METHODS, authorizer, refreshCredential } from "./oauth.js";
import type { FetchLike, OAuthCredential } from "./oauth.js";
import { buildClaudeCodeRequest, isClaudeOAuthRequest } from "./request.js";
import type { TurnState } from "./request.js";
import { rejectedBetas, rewriteResponse } from "./response.js";

const INTEGRATION_ID = "anthropic";
const PROVIDER_ID = "anthropic";
const INSTALL_KEY = "install-id";
/** Conversations whose last answered request is remembered for attribution. */
const MAX_SESSIONS = 512;

type Credential = OAuthCredential | { type: "key" | "external" };

interface Context {
  integration: {
    transform(callback: (editor: {
      method: { update(input: {
        integrationID: string;
        method: { id: string; type: "oauth"; label: string };
        authorize: () => Promise<unknown>;
        refresh: (credential: OAuthCredential) => Promise<OAuthCredential>;
        label: (credential: OAuthCredential) => string | undefined;
      }): void };
    }) => void): Promise<unknown>;
    reload(): Promise<void>;
    connection: {
      active(integrationID: string): Promise<unknown>;
      resolve(connection: unknown): Promise<Credential | undefined>;
    };
  };
  storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: string): Promise<void>;
  };
  session: {
    hook<K extends keyof Hooks>(name: K, handler: Hooks[K], options: { providerID: string }): Promise<unknown>;
  };
}

export interface RequestEvent {
  sessionID: string;
  request: Request;
  response?: Response;
}

export interface ResponseEvent {
  request: Request;
  response: Response;
}

interface Hooks {
  "http.request": (event: RequestEvent) => Promise<void>;
  "http.response": (event: ResponseEvent) => Promise<void>;
}

interface Sent {
  url: string;
  hostHeaders: Headers;
  body: Record<string, unknown>;
  sessionID: string;
  accountID?: string;
  main: boolean;
  version: string;
  signal: AbortSignal;
}

export interface Runtime {
  installID: string;
  /** Account of the signed-in Claude login that owns `token`, when known. */
  accountID(token: string): Promise<string | undefined>;
  fetch: (request: Request) => Promise<Response>;
}

export function createClaudeCode(runtime: Runtime) {
  const turns = new Map<string, TurnState>();
  const rejected = new Set<string>();
  const sent = new WeakMap<Request, Sent>();

  async function build(input: Omit<Sent, "main" | "version">): Promise<Request> {
    const built = await buildClaudeCodeRequest({
      headers: input.hostHeaders,
      body: input.body,
      sessionID: input.sessionID,
      installID: runtime.installID,
      accountID: input.accountID,
      previous: turns.get(input.sessionID),
      rejectedBetas: rejected,
    });
    const request = new Request(input.url, { method: "POST", headers: built.headers, body: built.body, signal: input.signal });
    sent.set(request, { ...input, main: built.main, version: built.version });
    return request;
  }

  function remember(sessionID: string, turn: TurnState) {
    turns.delete(sessionID);
    turns.set(sessionID, turn);
    if (turns.size > MAX_SESSIONS) {
      const oldest = turns.keys().next().value;
      if (oldest !== undefined) turns.delete(oldest);
    }
  }

  return {
    async request(event: RequestEvent) {
      if (event.response || !isClaudeOAuthRequest(event.request)) return;
      const token = event.request.headers.get("authorization")!.slice("Bearer ".length);
      event.request = await build({
        url: event.request.url,
        hostHeaders: new Headers(event.request.headers),
        body: await event.request.clone().json(),
        sessionID: event.sessionID,
        accountID: await runtime.accountID(token),
        signal: event.request.signal,
      });
    },
    async response(event: ResponseEvent) {
      const request = sent.get(event.request);
      if (!request) return;
      let response = event.response;
      if (response.status === 400) {
        // One retry when Anthropic names a stale fingerprint: a newer required version or refused betas.
        const message = await response.clone().text();
        const refused = rejectedBetas(message);
        const adopted = adoptRequiredVersion(message, request.version);
        for (const beta of refused) rejected.add(beta);
        if (adopted || refused.length > 0) response = await runtime.fetch(await build(request));
      }
      const sessionID = request.sessionID;
      event.response = await rewriteResponse(response, request.main ? (turn) => remember(sessionID, turn) : undefined);
    },
  };
}

async function installID(storage: Context["storage"]): Promise<string> {
  const stored = await storage.get(INSTALL_KEY);
  if (typeof stored === "string" && stored) return stored;
  const created = randomUUID();
  await storage.set(INSTALL_KEY, created);
  return created;
}

const fetchImpl: FetchLike = (input, init) => fetch(input, init);

export default {
  id: "claude-code",
  async setup(ctx: Context) {
    await ctx.integration.transform((editor) => {
      for (const method of METHODS) {
        editor.method.update({
          integrationID: INTEGRATION_ID,
          method: { id: method.id, type: "oauth", label: method.label },
          authorize: authorizer(method, fetchImpl),
          refresh: (credential) => refreshCredential(credential, fetchImpl),
          label: (credential) => credential.metadata?.email,
        });
      }
    });
    await ctx.integration.reload();

    let known: { token: string; accountID?: string } | undefined;
    const claude = createClaudeCode({
      installID: await installID(ctx.storage),
      async accountID(token) {
        if (known?.token === token) return known.accountID;
        // The account id only enriches `metadata.user_id`; a failed lookup must not fail the request.
        const credential = await ctx.integration.connection.active(INTEGRATION_ID)
          .then((connection) => connection ? ctx.integration.connection.resolve(connection) : undefined)
          .catch(() => undefined);
        if (credential?.type !== "oauth" || credential.access !== token) return undefined;
        known = { token, accountID: credential.metadata?.accountId };
        return known.accountID;
      },
      fetch: (request) => fetch(request),
    });
    await ctx.session.hook("http.request", claude.request, { providerID: PROVIDER_ID });
    await ctx.session.hook("http.response", claude.response, { providerID: PROVIDER_ID });
  },
};
