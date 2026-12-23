import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { xxHash64 } from "../dist/xxhash64.js";
import { buildClaudeCodeRequest, isClaudeOAuthRequest, patchCch } from "../dist/request.js";
import { DEFAULT_CLAUDE_CODE_VERSION, IDENTITY, modelSupport } from "../dist/fingerprint.js";

const CCH_SEED = 0x4d659218e32a3268n;
const TOKEN = ["sk-ant-oat01", "fixture"].join("-");

// Reference values from Bun.hash.xxHash64 over bytes (i * 31 + 7) & 255.
const vectors: [number, string, string][] = [
  [0, "b8b30e7de65b46c5", "ef46db3751d8e999"], [1, "24932031b1bcb5c8", "a96c7f0ce858bbb7"],
  [3, "a28c477e1d8da247", "56e6957632a487f9"], [4, "9b547eedb914441", "c60d15b1e3ff8f04"],
  [7, "14dee89e4d40a5f1", "afbefc3d6c6f9a8e"], [8, "f7b38044deb4438", "3da5c7aa269683e0"],
  [31, "b14f30af7a11e258", "4a74f3a1a39ad4a1"], [32, "ace0552751861e04", "8d57d6a4671cc43d"],
  [33, "46d9ee5f93d038a8", "62c9fd21ed857664"], [64, "edb37c74f00505ee", "7bbabbc45729d17e"],
  [100, "20266f6569074e66", "efa0ad2d3e70c151"], [1000, "6a1baa14ca41de30", "99594f4828043d35"],
];

test("xxHash64 matches the reference for every tail and stripe length", () => {
  for (const [length, seeded, unseeded] of vectors) {
    const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + 7) & 255);
    assert.equal(xxHash64(bytes, CCH_SEED).toString(16), seeded, `seeded ${length}`);
    assert.equal(xxHash64(bytes, 0n).toString(16), unseeded, `unseeded ${length}`);
  }
});

const oauthHeaders = () => new Headers({
  authorization: `Bearer ${TOKEN}`,
  "anthropic-beta": "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01",
  "anthropic-version": "2023-06-01",
  "content-type": "application/json",
  "user-agent": "opencode/dev/0.0.0-dev-1434/cli",
  "x-opencode-session": "ses_fixture",
  "x-opencode-project": "project",
  "x-session-affinity": "ses_fixture",
  "x-session-id": "ses_fixture",
});

const ephemeral = { type: "ephemeral" };

function agentBody(breakpoints = 4) {
  return {
    model: "claude-sonnet-5-5",
    max_tokens: 32000,
    stream: true,
    thinking: { type: "adaptive" },
    system: [
      { type: "text", text: "You are an AI agent running in OpenCode.", cache_control: ephemeral },
      { type: "text", text: "# Your Model", ...(breakpoints >= 2 && { cache_control: ephemeral }) },
    ],
    tools: [
      { name: "bash", description: "Run", input_schema: { type: "object" }, ...(breakpoints >= 3 && { cache_control: ephemeral }) },
      { type: "web_search_20250305", name: "web_search" },
    ],
    tool_choice: { type: "tool", name: "bash" },
    messages: [
      { role: "user", content: [{ type: "text", text: "List the repository files please" }] },
      { role: "assistant", content: [{ type: "text", text: "Running." }, { type: "tool_use", id: "toolu_1", name: "bash", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "a.txt", ...(breakpoints >= 4 && { cache_control: ephemeral }) }] },
    ],
  };
}

function build(body: Record<string, unknown>, extra: Partial<Parameters<typeof buildClaudeCodeRequest>[0]> = {}) {
  const built = buildClaudeCodeRequest({
    headers: oauthHeaders(), body, sessionID: "ses_fixture", installID: "install", rejectedBetas: new Set(), ...extra,
  });
  return { ...built, wire: JSON.parse(new TextDecoder().decode(built.body)) };
}

test("only Messages calls with a Claude subscription token are rewritten", () => {
  const url = "https://api.anthropic.com/v1/messages?beta=true";
  assert.equal(isClaudeOAuthRequest(new Request(url, { method: "POST", headers: oauthHeaders() })), true);
  assert.equal(isClaudeOAuthRequest(new Request(url, { method: "POST", headers: { "x-api-key": "sk-ant-api03-key" } })), false);
  assert.equal(isClaudeOAuthRequest(new Request(url, { method: "POST", headers: { authorization: "Bearer sk-ant-api03-key" } })), false);
  assert.equal(isClaudeOAuthRequest(new Request("https://api.anthropic.com/v1/messages/count_tokens", { method: "POST", headers: oauthHeaders() })), false);
  const to = (target: string) => isClaudeOAuthRequest(new Request(target, { method: "POST", headers: oauthHeaders() }));
  assert.equal(to("http://127.0.0.1:4010/v1/messages"), true);
  for (const target of ["http://api.anthropic.com/v1/messages", "https://proxy.example/v1/messages", "https://api.anthropic.com.example/v1/messages"]) {
    assert.equal(to(target), false, target);
  }
});

test("an agent request carries Claude Code's headers and betas", () => {
  const { headers, main, version } = build(agentBody());
  assert.equal(main, true);
  assert.equal(version, DEFAULT_CLAUDE_CODE_VERSION);
  assert.equal(headers.get("user-agent"), `claude-cli/${DEFAULT_CLAUDE_CODE_VERSION} (external, cli)`);
  assert.equal(headers.get("authorization"), `Bearer ${TOKEN}`);
  assert.equal(headers.get("x-app"), "cli");
  assert.equal(headers.get("accept"), "application/json");
  assert.equal(headers.get("anthropic-dangerous-direct-browser-access"), "true");
  assert.equal(headers.get("x-stainless-lang"), "js");
  assert.equal(headers.get("x-claude-code-request-class"), "main");
  assert.equal(headers.get("x-claude-1p-request-class"), "main");
  assert.equal(headers.get("x-claude-code-sandy-plover"), '[{"name":"_bash"}]');
  assert.match(headers.get("x-claude-code-prompt-id")!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(headers.get("x-claude-code-session-id")!, /^[0-9a-f-]{36}$/);
  for (const name of ["x-opencode-session", "x-opencode-project", "x-session-affinity", "x-session-id", "x-api-key"]) {
    assert.equal(headers.has(name), false, name);
  }
  const betas = headers.get("anthropic-beta")!.split(",");
  assert.equal(betas[0], "claude-code-20250219");
  for (const beta of ["oauth-2025-04-20", "effort-2025-11-24", "thinking-binding-controls-2026-08-01", "fallback-credit-2026-06-01", "cache-diagnosis-2026-04-07"]) {
    assert.ok(betas.includes(beta), beta);
  }
  assert.equal(new Set(betas).size, betas.length);
  assert.ok(!betas.some((beta) => beta.startsWith("context-1m")));
});

test("the body gets billing, identity, prefixed tools, metadata and a valid cch", () => {
  const { wire, body } = build(agentBody());
  const billing = wire.system[0].text as string;
  assert.match(billing, new RegExp(`^x-anthropic-billing-header: cc_version=${DEFAULT_CLAUDE_CODE_VERSION.replaceAll(".", "\\.")}\\.[0-9a-f]{3}; cc_entrypoint=cli; cch=[0-9a-f]{5}; cc_prompt_id=[0-9a-f-]{36}; cc_turn_origin=human; cc_prompt_index=1; cc_turn_index=1;$`));
  assert.deepEqual(wire.system[1], { type: "text", text: IDENTITY });
  assert.equal(wire.system[2].text, "You are an AI agent running in OpenCode.");
  assert.deepEqual(wire.tools.map((tool: { name: string }) => tool.name), ["_bash", "web_search"]);
  assert.deepEqual(wire.tool_choice, { type: "tool", name: "_bash" });
  assert.equal(wire.messages[1].content[1].name, "_bash");
  const user = JSON.parse(wire.metadata.user_id);
  assert.deepEqual(Object.keys(user), ["device_id", "session_id"]);
  assert.match(user.device_id, /^[0-9a-f]{64}$/);
  assert.deepEqual(wire.diagnostics, { previous_message_id: null });
  assert.equal(Object.keys(wire).at(-1), "stream");

  // The attestation is XXH64 of the body with the placeholder in place.
  const text = new TextDecoder().decode(body);
  const cch = /cch=([0-9a-f]{5})/.exec(text)![1]!;
  const unpatched = new TextEncoder().encode(text.replace(`cch=${cch}`, "cch=00000"));
  assert.equal((xxHash64(unpatched, CCH_SEED) & 0xfffffn).toString(16).padStart(5, "0"), cch);
});

test("the billing version suffix follows Claude Code's fingerprint of the first prompt", () => {
  const { wire } = build(agentBody());
  // Characters 4, 7 and 20 of "List the repository files please".
  const expected = createHash("sha256").update(`59cf53e54c78 ef${DEFAULT_CLAUDE_CODE_VERSION}`).digest("hex").slice(0, 3);
  assert.match(wire.system[0].text, new RegExp(`cc_version=[0-9.]+\\.${expected};`));
});

test("the identity block takes a cache breakpoint only while fewer than four are used", () => {
  assert.equal(build(agentBody(4)).wire.system[1].cache_control, undefined);
  assert.deepEqual(build(agentBody(3)).wire.system[1].cache_control, ephemeral);
  const hourly = agentBody(2);
  hourly.system[0].cache_control = { type: "ephemeral", ttl: "1h" } as typeof ephemeral;
  const { wire, headers } = build(hourly);
  assert.deepEqual(wire.system[1].cache_control, { type: "ephemeral", ttl: "1h" });
  assert.ok(headers.get("anthropic-beta")!.includes("extended-cache-ttl-2025-04-11"));
});

test("a title request is a side query", () => {
  const { headers, wire, main } = build({
    model: "claude-haiku-5-5", max_tokens: 32000, stream: true, thinking: { type: "disabled" },
    system: [{ type: "text", text: "You name conversations", cache_control: ephemeral }],
    messages: [{ role: "user", content: [{ type: "text", text: "Here is the first message" }] }],
  });
  assert.equal(main, false);
  assert.equal(headers.get("x-claude-code-request-class"), "auxiliary");
  assert.equal(headers.get("x-claude-1p-request-class"), "summary-extraction");
  assert.equal(headers.has("x-claude-code-prompt-id"), false);
  const betas = headers.get("anthropic-beta")!.split(",");
  assert.equal(betas.includes("claude-code-20250219"), false);
  assert.ok(betas.includes("claude-code-side-query-2026-09-29"));
  assert.ok(betas.includes("structured-outputs-2025-12-15"));
  assert.equal(wire.diagnostics, undefined);
  assert.equal(wire.tools, undefined);
});

test("the previous answer, account and refused betas reach the next request", () => {
  const { wire, headers } = build(agentBody(), {
    accountID: "acc-uuid",
    previous: { requestId: "req_011abc", messageId: "msg_01xyz" },
    rejectedBetas: new Set(["fallback-credit-2026-06-01", "oauth-2025-04-20"]),
  });
  assert.match(wire.system[0].text, /cch=[0-9a-f]{5}; cc_prev_req=req_011abc; cc_prompt_id=/);
  assert.deepEqual(wire.diagnostics, { previous_message_id: "msg_01xyz" });
  assert.equal(JSON.parse(wire.metadata.user_id).account_uuid, "acc-uuid");
  const betas = headers.get("anthropic-beta")!.split(",");
  assert.equal(betas.includes("fallback-credit-2026-06-01"), false);
  assert.ok(betas.includes("oauth-2025-04-20"));
});

test("cch is written only into the billing block of the system prompt", () => {
  const encoder = new TextEncoder();
  const userText = encoder.encode('{"messages":[{"content":"cch=00000"}]}');
  assert.equal(patchCch(userText), false);
  assert.equal(new TextDecoder().decode(userText), '{"messages":[{"content":"cch=00000"}]}');
});

test("model support follows the oh-my-pi compat table", () => {
  assert.deepEqual(modelSupport("claude-opus-5-5"), { perMessageEffort: true, midConversationToolChanges: true, turnScopedSystem: true, thinkingBindingControls: true });
  assert.deepEqual(modelSupport("claude-opus-4-8"), { perMessageEffort: false, midConversationToolChanges: true, turnScopedSystem: true, thinkingBindingControls: false });
  assert.deepEqual(modelSupport("claude-haiku-4-5-20251001"), { perMessageEffort: false, midConversationToolChanges: false, turnScopedSystem: false, thinkingBindingControls: false });
  assert.equal(modelSupport("claude-fable-5-2-fast").perMessageEffort, true);
});

test("OpenCode's environment header is reworded, the environment itself is kept", () => {
  const body = agentBody();
  body.system[1]!.text = "# Code Mode\nHere is some useful information about the environment you are running in:\n<env>\n  Platform: darwin\n</env>";
  const { wire } = build(body);
  assert.equal(wire.system[3].text, "# Code Mode\nEnvironment details:\n<env>\n  Platform: darwin\n</env>");
  assert.equal(body.system[1]!.text.includes("Here is some useful information"), true, "the host body is not mutated");
});

test("cache markers do not change attribution within a tool loop", () => {
  const body = agentBody();
  const prompt = body.messages[0].content[0];
  const id = () => build(body).headers.get("x-claude-code-prompt-id");
  const first = id();
  assert.ok(first);
  Object.assign(prompt, { cache_control: ephemeral });
  assert.equal(id(), first);
  Object.assign(prompt, { text: "A different prompt" });
  assert.notEqual(id(), first);
});

test("typed tools retain their API names in history, choice and attribution", () => {
  const body = agentBody();
  Object.assign(body.tools[0], { type: "bash_20250124" });
  const { wire, headers } = build(body);
  assert.equal(wire.tools[0].name, "bash");
  assert.equal(wire.tool_choice.name, "bash");
  assert.equal(wire.messages[1].content[1].name, "bash");
  assert.equal(headers.get("x-claude-code-sandy-plover"), '[{"name":"bash"}]');
});

test("an hourly message breakpoint never follows a new five-minute identity", () => {
  const hourly = { type: "ephemeral", ttl: "1h" };
  const { wire } = build({ ...agentBody(), system: [], tools: [], messages: [
    { role: "user", content: [{ type: "text", text: "hello", cache_control: hourly }] },
  ] });
  assert.deepEqual(wire.system[1].cache_control, hourly);
});
