// Runs the built plugin inside an isolated OpenCode Rune profile against a fake
// Anthropic endpoint. Needs the Rune CLI; set OPENCODE_BIN to use another one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const TOKEN = ["sk-ant-oat01", "e2e"].join("-");

async function cliPath(): Promise<string> {
  if (process.env.OPENCODE_BIN) return process.env.OPENCODE_BIN;
  const app = "/Applications/OpenCode (Rune).app/Contents/Resources/opencode-cli";
  if (existsSync(app)) return app;
  const base = join(homedir(), "Library", "Application Support", "rune-opencode", "cli");
  for (const entry of (await readdir(base).catch(() => [])).sort().reverse()) {
    if (existsSync(join(base, entry, "opencode-cli"))) return join(base, entry, "opencode-cli");
  }
  throw new Error("OpenCode CLI not found; set OPENCODE_BIN");
}

function run(bin: string, args: string[], env: NodeJS.ProcessEnv, input?: string, stopAt?: RegExp) {
  const { promise, resolve } = Promise.withResolvers<{ code: number | null; out: string; err: string }>();
  const child = spawn(bin, args, { cwd: root, env });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
    if (stopAt?.test(out)) child.kill("SIGTERM");
  });
  child.stderr.on("data", (chunk) => err += chunk);
  const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
  child.on("close", (code) => {
    clearTimeout(timer);
    resolve({ code, out, err });
  });
  child.stdin.end(input ?? "");
  return promise;
}

interface Block {
  type: string;
  name?: string;
  text?: string;
  id?: string;
  input?: unknown;
}

interface Wire {
  tools?: { name: string }[];
  system: { text: string }[];
  messages: { content: string | Block[] }[];
  metadata: { user_id: string };
  diagnostics?: unknown;
}

interface Seen {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Wire;
}

function contentBlocks(body: Wire): Block[] {
  return body.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []);
}

type SseEvent = { type: string; [key: string]: unknown };

function sse(events: SseEvent[]): string {
  return events.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

function answer(id: string, blocks: Block[], stop: string): string {
  return sse([
    { type: "message_start", message: { id, type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    ...blocks.flatMap((block, index): SseEvent[] => block.type === "tool_use"
      ? [
        { type: "content_block_start", index, content_block: { ...block, input: {} } },
        { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } },
        { type: "content_block_stop", index },
      ]
      : [
        { type: "content_block_start", index, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } },
        { type: "content_block_stop", index },
      ]),
    { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ]);
}

/** Fake Messages API: the agent first calls `execute`, then answers with the tool result. */
function fakeAnthropic() {
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => raw += chunk);
    request.on("end", () => {
      const body: Wire = JSON.parse(raw || "{}");
      seen.push({ url: request.url ?? "", headers: request.headers, body });
      response.writeHead(200, { "content-type": "text/event-stream", "request-id": `req_e2e${seen.length}` });
      if (!body.tools?.length) {
        response.end(answer("msg_title", [{ type: "text", text: "E2E title" }], "end_turn"));
        return;
      }
      const results = contentBlocks(body).filter((block) => block.type === "tool_result");
      response.end(results.length
        ? answer("msg_done", [{ type: "text", text: "CLAUDE-E2E-DONE" }], "end_turn")
        : answer("msg_tool", [{ type: "tool_use", id: "toolu_e2e", name: "_execute", input: { code: "6 * 7" } }], "tool_use"));
    });
  });
  return { server, seen };
}

test("Rune sends Claude Code requests through the plugin and runs the tool Claude called", { timeout: 300_000 }, async (t) => {
  const { server, seen } = fakeAnthropic();
  const { promise: listening, resolve } = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", resolve);
  await listening;
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  const temp = await mkdtemp(join(tmpdir(), "opencode-claude-code-e2e-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const config = join(temp, "config");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "opencode.jsonc"), JSON.stringify({
    plugins: [root],
    providers: { anthropic: { settings: { baseURL: `http://127.0.0.1:${port}/v1` } } },
  }));
  const env = {
    ...process.env,
    OPENCODE_CONFIG_DIR: config,
    OPENCODE_TEST_HOME: join(temp, "home"),
    XDG_DATA_HOME: join(temp, "data"),
    XDG_CACHE_HOME: join(temp, "cache"),
    XDG_STATE_HOME: join(temp, "state"),
    NO_COLOR: "1",
  };
  const bin = await cliPath();

  // The sign-in starts with Claude's authorize URL; stop once it is printed.
  const login = await run(bin, ["auth", "login", "anthropic", "--method", "claude", "--standalone"], env, undefined, /claude\.ai\/oauth\/authorize\S+/);
  const authorize = new URL(/https:\/\/claude\.ai\/oauth\/authorize\S+/.exec(login.out)?.[0] ?? "https://invalid.example");
  assert.equal(authorize.searchParams.get("client_id"), "9d1c250a-e61b-44d9-88ed-5944d1962f5e", login.out + login.err);
  assert.match(authorize.searchParams.get("redirect_uri") ?? "", /^http:\/\/localhost:\d+\/callback$/);

  const imported = await run(bin, ["auth", "import", "--standalone"], env, JSON.stringify([{
    id: "cred_e2e0000000000ClaudeCode01",
    integrationID: "anthropic",
    label: "e2e@example.test",
    active: true,
    value: {
      type: "oauth", methodID: "claude", access: TOKEN, refresh: "refresh-e2e", expires: Date.now() + 3_600_000,
      metadata: { email: "e2e@example.test", accountId: "acc-e2e" },
    },
  }]));
  assert.equal(imported.code, 0, imported.out + imported.err);

  const result = await run(bin, ["run", "--standalone", "--auto", "-m", "anthropic/claude-sonnet-5-5", "Compute six times seven"], env);
  assert.equal(result.code, 0, result.out + result.err);
  assert.match(result.out, /CLAUDE-E2E-DONE/);

  const agent = seen.filter((entry) => entry.body.tools?.length);
  assert.equal(agent.length, 2, JSON.stringify(seen.map((entry) => entry.url)));
  for (const { url, headers, body } of agent) {
    assert.equal(url, "/v1/messages?beta=true");
    assert.equal(headers.authorization, `Bearer ${TOKEN}`);
    assert.match(String(headers["user-agent"]), /^claude-cli\/\d+\.\d+\.\d+ \(external, cli\)$/);
    assert.equal(headers["x-app"], "cli");
    assert.equal(headers["x-api-key"], undefined);
    assert.equal(Object.keys(headers).some((name) => name.startsWith("x-opencode-")), false);
    assert.match(String(headers["anthropic-beta"]), /^claude-code-20250219,oauth-2025-04-20,/);
    assert.match(body.system[0].text, /^x-anthropic-billing-header: cc_version=[\d.]+\.[0-9a-f]{3}; cc_entrypoint=cli; cch=[0-9a-f]{5};/);
    assert.equal(body.system[1].text, "You are Claude Code, Anthropic's official CLI for Claude.");
    assert.ok((body.tools ?? []).every((tool: { name: string }) => tool.name.startsWith("_")));
    assert.equal(JSON.parse(body.metadata.user_id).account_uuid, "acc-e2e");
  }
  const [first, second] = agent;
  assert.deepEqual(first!.body.diagnostics, { previous_message_id: null });
  assert.deepEqual(second!.body.diagnostics, { previous_message_id: "msg_tool" });
  assert.match(second!.body.system[0].text, /cc_prev_req=req_e2e\d+;/);
  const call = contentBlocks(second!.body).find((block) => block.type === "tool_use");
  assert.equal(call?.name, "_execute");
  const output = JSON.stringify(second!.body.messages.at(-1));
  assert.match(output, /42/, output);
});
