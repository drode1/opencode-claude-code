import assert from "node:assert/strict";
import test from "node:test";
import { adoptRequiredVersion, claudeCodeVersion, DEFAULT_CLAUDE_CODE_VERSION } from "../dist/fingerprint.js";
import { rejectedBetas, rewriteResponse } from "../dist/response.js";
import { createClaudeCode } from "../dist/index.js";
import type { TurnState } from "../dist/request.js";

const TOKEN = ["sk-ant-oat01", "fixture"].join("-");

function sse(events: [string, unknown][]): string {
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

const toolStream = sse([
  ["message_start", { type: "message_start", message: { id: "msg_01abc", type: "message", role: "assistant", content: [] } }],
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "_bash", input: {} } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"command\":\"_bash\"}" } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ["message_stop", { type: "message_stop" }],
]);

/** Splits the text into chunks that cut lines and multibyte characters. */
function chunked(text: string, size: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += size) controller.enqueue(bytes.slice(offset, offset + size));
      controller.close();
    },
  });
}

test("streamed tool calls get OpenCode's names back, other bytes stay as sent", async () => {
  const response = new Response(chunked(toolStream, 7), {
    headers: { "content-type": "text/event-stream", "request-id": "req_01xyz" },
  });
  let turn: TurnState | undefined;
  const text = await (await rewriteResponse(response, (value) => { turn = value; })).text();
  assert.match(text, /"name":"bash"/);
  assert.doesNotMatch(text, /"name":"_bash"/);
  assert.ok(text.includes('"partial_json":"{\\"command\\":\\"_bash\\"}"'), "tool input is not touched");
  assert.equal(text.split("\n").length, toolStream.split("\n").length);
  assert.deepEqual(turn, { requestId: "req_01xyz", messageId: "msg_01abc" });
});

test("a JSON answer gets OpenCode's tool names back", async () => {
  const body = { id: "msg_02", content: [{ type: "text", text: "_x" }, { type: "tool_use", id: "t", name: "_read", input: {} }] };
  const response = new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const rewritten = await (await rewriteResponse(response)).json();
  assert.equal(rewritten.content[1].name, "read");
  assert.equal(rewritten.content[0].text, "_x");
});

test("errors pass through untouched", async () => {
  const response = new Response("{\"type\":\"error\"}", { status: 429, headers: { "content-type": "application/json" } });
  assert.equal(await rewriteResponse(response), response);
});

test("refused betas and a required version are read from the 400", () => {
  assert.deepEqual(
    rejectedBetas("Unexpected value(s) `fallback-credit-2026-06-01`, `oauth-2025-04-20` for the `anthropic-beta` header"),
    ["fallback-credit-2026-06-01"],
  );
  assert.deepEqual(rejectedBetas("other"), []);
  assert.equal(adoptRequiredVersion("claude_code_version_too_old: version 2.1.0 or newer is required", DEFAULT_CLAUDE_CODE_VERSION), false);
  assert.equal(claudeCodeVersion(), DEFAULT_CLAUDE_CODE_VERSION);
});

function messagesRequest(body: unknown) {
  return new Request("https://api.anthropic.com/v1/messages?beta=true", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body),
  });
}

const agent = {
  model: "claude-opus-5-5",
  stream: true,
  thinking: { type: "adaptive" },
  tools: [{ name: "bash", input_schema: { type: "object" } }],
  messages: [{ role: "user", content: "hello there, Claude" }],
};

test("a stale version is adopted and the request is sent once more", async () => {
  const fetched: Request[] = [];
  const claude = createClaudeCode({
    installID: "install",
    accountID: async () => "acc",
    fetch: async (request) => {
      fetched.push(request);
      return new Response(toolStream, { headers: { "content-type": "text/event-stream", "request-id": "req_02" } });
    },
  });
  const event = { sessionID: "ses_1", request: messagesRequest(agent) } as { sessionID: string; request: Request; response?: Response };
  await claude.request(event);
  assert.equal(event.request.headers.get("user-agent"), `claude-cli/${DEFAULT_CLAUDE_CODE_VERSION} (external, cli)`);
  const rejected = new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "claude_code_version_too_old: version 9.9.9 or newer is required" } }), {
    status: 400, headers: { "content-type": "application/json" },
  });
  const response = { request: event.request, response: rejected };
  await claude.response(response);
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0]!.headers.get("user-agent"), "claude-cli/9.9.9 (external, cli)");
  assert.match(await fetched[0]!.clone().text(), /cc_version=9\.9\.9\./);
  assert.match(await response.response.text(), /"name":"bash"/);

  // The next request of the session refers to the answer just read.
  const next = { sessionID: "ses_1", request: messagesRequest(agent) } as { sessionID: string; request: Request };
  await claude.request(next);
  const wire = await next.request.json();
  assert.deepEqual(wire.diagnostics, { previous_message_id: "msg_01abc" });
  assert.match(wire.system[0].text, /cc_prev_req=req_02;/);
  assert.equal(JSON.parse(wire.metadata.user_id).account_uuid, "acc");
});

test("refused betas are dropped and requests by API key are left alone", async () => {
  const fetched: Request[] = [];
  const claude = createClaudeCode({
    installID: "install",
    accountID: async () => undefined,
    fetch: async (request) => {
      fetched.push(request);
      return new Response("{}", { headers: { "content-type": "application/json" } });
    },
  });
  const event = { sessionID: "ses_2", request: messagesRequest(agent) };
  await claude.request(event);
  await claude.response({
    request: event.request,
    response: new Response("Unexpected value(s) `tool-provenance-2026-10-26` for the `anthropic-beta` header", { status: 400 }),
  });
  assert.equal(fetched[0]!.headers.get("anthropic-beta")!.includes("tool-provenance-2026-10-26"), false);

  const keyed = new Request("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": "key" }, body: "{}" });
  const plain = { sessionID: "ses_3", request: keyed };
  await claude.request(plain);
  assert.equal(plain.request, keyed);
});
