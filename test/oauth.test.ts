import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { CLIENT_ID, METHODS, OAuthError, REFRESH_URL, TOKEN_URL, authorizer, parsePasted, refreshCredential } from "../dist/oauth.js";

const [regular, longLived] = METHODS;

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** Fake Claude OAuth endpoints; `token` answers each token call in turn. */
function endpoints(token: (call: Call) => Response, bootstrap?: Record<string, string>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    const call = { url, headers: Object.fromEntries(new Headers(init.headers)), body: init.body ? JSON.parse(String(init.body)) : {} };
    calls.push(call);
    if (url.startsWith("https://api.anthropic.com/api/claude_cli/bootstrap")) {
      return bootstrap ? Response.json({ oauth_account: bootstrap }) : new Response("no", { status: 500 });
    }
    return token(call);
  };
  return { calls, fetch };
}

const grant = (extra: Record<string, unknown> = {}) => Response.json({
  access_token: "access-1", refresh_token: "refresh-1", expires_in: 28800,
  account: { uuid: "acc-1", email_address: "me@example.test" }, organization: { uuid: "org-1", name: "Max" }, ...extra,
});

test("the browser callback completes a Claude Pro/Max sign-in", async () => {
  const { calls, fetch } = endpoints(() => grant());
  const authorization = await authorizer(regular!, fetch, 0)();
  assert.equal(authorization.mode, "auto");
  const url = new URL(authorization.url);
  assert.equal(url.origin + url.pathname, "https://claude.ai/oauth/authorize");
  const params = Object.fromEntries(url.searchParams);
  assert.equal(params.client_id, CLIENT_ID);
  assert.equal(params.code, "true");
  assert.equal(params.response_type, "code");
  assert.equal(params.code_challenge_method, "S256");
  assert.equal(params.scope, "org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload");
  assert.match(params.redirect_uri!, /^http:\/\/localhost:\d+\/callback$/);

  // A stray request without the state neither ends nor answers the sign-in.
  const stray = await globalThis.fetch(params.redirect_uri + "?code=evil&state=wrong");
  assert.equal(stray.status, 404);

  const callback = await globalThis.fetch(`${params.redirect_uri}?code=the-code&state=${params.state}`);
  assert.equal(callback.status, 200);
  const credential = await authorization.callback;
  assert.equal(credential.type, "oauth");
  assert.equal(credential.methodID, "claude");
  assert.equal(credential.access, "access-1");
  assert.equal(credential.refresh, "refresh-1");
  assert.ok(Math.abs(credential.expires - (Date.now() + 28800_000)) < 5000);
  assert.deepEqual(credential.metadata, { accountId: "acc-1", email: "me@example.test", orgId: "org-1", orgName: "Max" });

  assert.equal(calls.length, 1, "identity came with the token, no bootstrap");
  const exchange = calls[0]!;
  assert.equal(exchange.url, TOKEN_URL);
  assert.equal(exchange.headers["content-type"], "application/json");
  assert.equal(exchange.headers["user-agent"], "axios/1.15.2", "the host default UA is rate-limited");
  assert.deepEqual(Object.keys(exchange.body).sort(), ["client_id", "code", "code_verifier", "grant_type", "redirect_uri", "state"]);
  assert.equal(exchange.body.grant_type, "authorization_code");
  assert.equal(exchange.body.code, "the-code");
  assert.equal(exchange.body.state, params.state);
  assert.equal(exchange.body.redirect_uri, params.redirect_uri);
  assert.equal(createHash("sha256").update(String(exchange.body.code_verifier)).digest("base64url"), params.code_challenge);
});

test("a pasted code#state signs in with the 1-year token and identity from bootstrap", async () => {
  const { calls, fetch } = endpoints(
    () => Response.json({ access_token: "long", expires_in: 31_536_000 }),
    { account_uuid: "acc-2", account_email: "two@example.test", organization_uuid: "org-2", organization_name: "Team" },
  );
  const authorization = await authorizer(longLived!, fetch, 0)();
  const state = new URL(authorization.url).searchParams.get("state");
  assert.equal(new URL(authorization.url).searchParams.get("scope"), "user:inference user:profile");
  await assert.rejects(authorization.submit!("pasted#not-this-state"), OAuthError);
  await authorization.submit!(`pasted-code#${state}`);
  const credential = await authorization.callback;
  assert.equal(credential.methodID, "claude-long-lived");
  assert.equal(credential.refresh, "");
  assert.deepEqual(credential.metadata, { accountId: "acc-2", email: "two@example.test", orgId: "org-2", orgName: "Team" });
  assert.equal(calls[0]!.body.code, "pasted-code");
  assert.equal(calls[0]!.body.expires_in, 31_536_000);
  assert.equal(calls[1]!.headers["anthropic-beta"], "oauth-2025-04-20");
  await assert.rejects(authorization.submit!(`again#${state}`), /already finished/);
});

test("pasted redirects are read in every form Claude shows", () => {
  assert.deepEqual(parsePasted(" http://localhost:54545/callback?code=c1&state=s1 "), { code: "c1", state: "s1" });
  assert.deepEqual(parsePasted("c2#s2"), { code: "c2", state: "s2" });
  assert.deepEqual(parsePasted("c3"), { code: "c3" });
  assert.throws(() => parsePasted("https://localhost/callback?error=access_denied"), /access_denied/);
});

const stored = {
  type: "oauth" as const, methodID: "claude", access: "old", refresh: "refresh-0", expires: 0,
  metadata: { accountId: "acc-1", email: "me@example.test", orgId: "org-1", orgName: "Max" },
};

test("refresh renews like Claude Code and keeps the organization of the login", async () => {
  const { calls, fetch } = endpoints(() => Response.json({
    access_token: "access-2", expires_in: 3600, organization: { uuid: "other-org", name: "Other" },
  }));
  const renewed = await refreshCredential(stored, fetch, () => 1000);
  assert.deepEqual(renewed, { ...stored, access: "access-2", refresh: "refresh-0", expires: 3_601_000 });
  assert.equal(calls[0]!.url, REFRESH_URL);
  assert.equal(calls[0]!.headers["user-agent"], "axios/1.15.2");
  assert.equal(calls[0]!.headers.accept, "application/json, text/plain, */*");
  assert.deepEqual(calls[0]!.body, {
    grant_type: "refresh_token", refresh_token: "refresh-0", client_id: CLIENT_ID,
    scope: "user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload user:plugins",
  });
});

test("an older grant refused for scope is renewed with its own scopes", async () => {
  const { calls, fetch } = endpoints((call) => call.body.scope
    ? Response.json({ error: "invalid_scope" }, { status: 400 })
    : grant({ refresh_token: "refresh-2" }));
  const renewed = await refreshCredential({ ...stored, refresh: "older" }, fetch);
  assert.equal(renewed.refresh, "refresh-2");
  assert.equal(calls.length, 2);
  assert.equal("scope" in calls[1]!.body, false);
});

test("a dead grant asks for a new sign-in, a held account does not", async () => {
  const dead = endpoints(() => Response.json({ error: "invalid_grant", error_description: "Refresh token expired" }, { status: 400 }));
  await assert.rejects(refreshCredential({ ...stored, refresh: "dead" }, dead.fetch), (error: OAuthError) => error.auth && error.status === 400);
  const held = endpoints(() => Response.json({ error: "invalid_grant", error_description: "account_on_hold" }, { status: 400 }));
  await assert.rejects(refreshCredential({ ...stored, refresh: "held" }, held.fetch), (error: OAuthError) => !error.auth);
  const longLived = endpoints(() => grant());
  await assert.rejects(refreshCredential({ ...stored, refresh: "" }, longLived.fetch), (error: OAuthError) => error.auth);
  assert.equal(longLived.calls.length, 0);
});

test("manual sign-in requires a code bound to this login", async () => {
  const { fetch, calls } = endpoints(() => grant());
  const login = await authorizer(regular!, fetch, 0)();
  const state = new URL(login.url).searchParams.get("state");
  try {
    for (const value of ["bare", "bare#", `#${state}`, "http://localhost/callback?code=c"]) {
      await assert.rejects(login.submit(value), OAuthError);
    }
    assert.equal(calls.length, 0);
  } finally {
    await login.submit(`ok#${state}`).catch(() => {});
    await login.callback;
  }
});

test("a failed sign-in can be awaited after the host has left the dialog", async () => {
  const { fetch } = endpoints(() => new Response("denied", { status: 400 }));
  const login = await authorizer(regular!, fetch, 0)();
  await login.submit(`code#${new URL(login.url).searchParams.get("state")}`);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(login.callback, OAuthError);
});

test("refresh is shared for the same grant and retried after a failure", async () => {
  const shared = { ...stored, refresh: "shared" };
  const { fetch, calls } = endpoints(() => grant());
  await Promise.all([refreshCredential(shared, fetch), refreshCredential({ ...shared }, fetch),
    refreshCredential({ ...stored, refresh: "other" }, fetch)]);
  assert.equal(calls.length, 2);
  await refreshCredential(shared, fetch);
  assert.equal(calls.length, 2);
  const denied = endpoints(() => new Response("denied", { status: 400 }));
  await assert.rejects(refreshCredential({ ...stored, refresh: "denied" }, denied.fetch), OAuthError);
  await assert.rejects(refreshCredential({ ...stored, refresh: "denied" }, denied.fetch), OAuthError);
  assert.equal(denied.calls.length, 2);
});

test("a late caller with the spent refresh token gets the rotated grant for a minute", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { fetch, calls } = endpoints(() => grant());
  const spent = { ...stored, refresh: "spent" };
  const first = await refreshCredential(spent, fetch);
  const late = await refreshCredential(spent, fetch);
  assert.equal(late.access, first.access);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(60_000);
  await refreshCredential(spent, fetch);
  assert.equal(calls.length, 2);
});
