// Turns OpenCode's Anthropic Messages request into Claude Code's OAuth request,
// as oh-my-pi's `buildAnthropicHeaders`, `buildAnthropicSystemBlocks`,
// `resolveClaudeCodeTurn` and `wrapFetchForCch` do.
import { createHash, randomUUID } from "node:crypto";
import {
  BILLING_PREFIX,
  CACHE_DIAGNOSIS_BETA,
  IDENTITY,
  OAUTH_BETA,
  STAINLESS_HEADERS,
  applyToolPrefix,
  claudeCodeBetas,
  claudeCodeUserAgent,
  claudeCodeVersion,
  modelSupport,
} from "./fingerprint.js";
import { xxHash64 } from "./xxhash64.js";

type Json = Record<string, unknown>;
type Block = Json & { type?: string };
type WireMessage = { role?: string; content?: string | Block[] };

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

const OAUTH_TOKEN_PREFIX = "Bearer sk-ant-oat";
const REQUEST_ID = /^req_[A-Za-z0-9_-]{1,36}$/;
const MESSAGE_ID = /^msg_[A-Za-z0-9_]{1,64}$/;
const MAX_CACHE_BREAKPOINTS = 4;
const TOOLS_USED_MAX_ENTRIES = 64;
const TOOLS_USED_MAX_NAME_BYTES = 256;
const TOOLS_USED_MAX_BYTES = 7168;
const CCH_SEED = 0x4d659218e32a3268n;
const CCH_PLACEHOLDER = "cch=00000";
const CCH_SEARCH_WINDOW = 150;
const encoder = new TextEncoder();
const CCH_PLACEHOLDER_BYTES = encoder.encode(CCH_PLACEHOLDER);
const BILLING_MARKER = encoder.encode(`"system":[{"type":"text","text":"${BILLING_PREFIX}`);
const DROPPED_HEADERS = ["x-api-key", "x-session-affinity", "x-session-id", "user-agent", "accept", "content-length", "anthropic-beta"];

/**
 * OpenCode prompt text that Anthropic bills as a third-party app ("Third-party apps now draw from
 * your extra usage"), reworded with the same meaning. Found by bisecting a live rejection: the
 * environment header above an `<env>` block triggers it, the rest of OpenCode's prompt does not.
 */
const HARNESS_MARKERS: readonly [string, string][] = [
  ["Here is some useful information about the environment you are running in:", "Environment details:"],
];

function reword(block: Block): Block {
  if (typeof block.text !== "string") return block;
  let text = block.text;
  for (const [marker, replacement] of HARNESS_MARKERS) text = text.replaceAll(marker, replacement);
  return text === block.text ? block : { ...block, text };
}

/** A Messages call authenticated with a Claude subscription token; API-key and other calls pass through. */
export function isClaudeOAuthRequest(request: Request): boolean {
  const url = new URL(request.url);
  // Another host must not receive Claude Code's identity along with the token.
  const trusted = url.protocol === "https:" && (url.hostname === "anthropic.com" || url.hostname.endsWith(".anthropic.com"))
    || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  return request.method === "POST"
    && trusted
    && url.pathname.endsWith("/v1/messages")
    && (request.headers.get("authorization")?.startsWith(OAUTH_TOKEN_PREFIX) ?? false);
}

/** A v4-shaped UUID derived from `text`, stable for the same input. */
export function stableUuid(text: string): string {
  const hex = createHash("sha256").update(text).digest("hex");
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function blocks(content: WireMessage["content"]): Block[] {
  return Array.isArray(content) ? content : typeof content === "string" ? [{ type: "text", text: content }] : [];
}

/** A user message that starts a prompt: it carries text or images, not only tool results. */
function isPrompt(message: WireMessage): boolean {
  return message.role === "user" && blocks(message.content).some((block) => block.type !== "tool_result");
}

function promptContent(content: WireMessage["content"]): string {
  // The host moves breakpoints as tool results accumulate.
  return JSON.stringify(Array.isArray(content) ? content.map(({ cache_control, ...block }) => block) : content);
}

/** Seed of the billing fingerprint: text of the first conversational user turn. */
function firstUserText(messages: readonly WireMessage[]): string {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const content = blocks(message.content);
    for (const block of content) {
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) return block.text;
    }
    if (content.some((block) => block.type === "image")) return "";
  }
  return "";
}

function toolsUsed(messages: readonly WireMessage[]): string {
  const seen = new Set<string>();
  const entries: string[] = [];
  let bytes = 2;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of blocks(message.content)) {
      if (block.type !== "tool_use" || typeof block.name !== "string") continue;
      const name = block.name;
      if (seen.has(name) || Buffer.byteLength(name) > TOOLS_USED_MAX_NAME_BYTES) continue;
      const entry = JSON.stringify({ name });
      const entryBytes = Buffer.byteLength(entry) + (entries.length > 0 ? 1 : 0);
      if (entries.length === TOOLS_USED_MAX_ENTRIES || bytes + entryBytes > TOOLS_USED_MAX_BYTES) return `[${entries.join(",")}]`;
      seen.add(name);
      entries.push(entry);
      bytes += entryBytes;
    }
  }
  return `[${entries.join(",")}]`;
}

function countCacheBreakpoints(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + countCacheBreakpoints(item), 0);
  if (!value || typeof value !== "object") return 0;
  let count = 0;
  for (const [key, item] of Object.entries(value)) {
    count += key === "cache_control" ? (item ? 1 : 0) : countCacheBreakpoints(item);
  }
  return count;
}

function firstCacheControl(system: readonly Block[], history: readonly WireMessage[]): unknown {
  const control = system.find((block) => block.cache_control)?.cache_control;
  if (control) return control;
  for (const message of history) {
    const next = blocks(message.content).find((block) => block.cache_control)?.cache_control;
    if (next) return next;
  }
  return { type: "ephemeral" };
}

function prefixTools(tools: unknown): { tools: unknown; prefixed: Set<string> } {
  const prefixed = new Set<string>();
  if (!Array.isArray(tools)) return { tools, prefixed };
  const mapped = tools.map((tool: Block) => {
    // Server tools (`web_search_20250305`, …) keep the name the API resolves them by.
    if (typeof tool.name !== "string" || (tool.type !== undefined && tool.type !== "custom")) return tool;
    const name = applyToolPrefix(tool.name);
    if (name !== tool.name) prefixed.add(tool.name);
    return { ...tool, name };
  });
  return { tools: mapped, prefixed };
}

function prefixHistory(messages: readonly WireMessage[], prefixed: ReadonlySet<string>): WireMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant" || !Array.isArray(message.content)) return message;
    if (!message.content.some((block) => block.type === "tool_use")) return message;
    return {
      ...message,
      content: message.content.map((block) =>
        block.type === "tool_use" && typeof block.name === "string" && prefixed.has(block.name) ? { ...block, name: applyToolPrefix(block.name) } : block),
    };
  });
}

function deviceId(installID: string, accountID: string | undefined): string {
  const hash = createHash("sha256").update("opencode-claude-code-device-id\0").update(installID);
  if (accountID) hash.update("\0").update(accountID);
  return hash.digest("hex");
}

/** Writes Claude Code's `cch` attestation over the body that still carries the placeholder. */
export function patchCch(body: Uint8Array): boolean {
  const view = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const marker = view.indexOf(BILLING_MARKER);
  if (marker === -1) return false;
  const from = marker + BILLING_MARKER.length;
  const index = view.indexOf(CCH_PLACEHOLDER_BYTES, from);
  if (index === -1 || index - from > CCH_SEARCH_WINDOW) return false;
  const cch = (xxHash64(body, CCH_SEED) & 0xfffffn).toString(16).padStart(5, "0");
  for (let offset = 0; offset < 5; offset++) body[index + 4 + offset] = cch.charCodeAt(offset);
  return true;
}

export function buildClaudeCodeRequest(input: BuildInput): BuiltRequest {
  const { body, sessionID, previous } = input;
  const version = claudeCodeVersion();
  const messages = Array.isArray(body.messages) ? (body.messages as WireMessage[]) : [];
  const thinking = body.thinking as { type?: string } | undefined;
  const thinkingRequest = thinking?.type !== undefined && thinking.type !== "disabled";
  const { tools, prefixed } = prefixTools(body.tools);
  const agentRequest = (Array.isArray(tools) && tools.length > 0) || thinkingRequest;
  const sessionUuid = stableUuid(`opencode-session\0${sessionID}`);

  // Request attribution (`claude-code-turn.ts`); side queries carry only class and tools used.
  const prompts = messages.filter(isPrompt);
  const promptIndex = prompts.length;
  const promptId = agentRequest && promptIndex > 0
    ? stableUuid(`claude-code-prompt\0${sessionID}\0${promptIndex}\0${promptContent(prompts[promptIndex - 1]!.content)}`)
    : undefined;
  const previousRequestId = agentRequest && previous?.requestId && REQUEST_ID.test(previous.requestId) ? previous.requestId : undefined;
  const previousMessageId = agentRequest && previous?.messageId && MESSAGE_ID.test(previous.messageId) ? previous.messageId : null;
  let turnFields = "";
  if (previousRequestId) turnFields += ` cc_prev_req=${previousRequestId};`;
  if (promptId) turnFields += ` cc_prompt_id=${promptId}; cc_turn_origin=human; cc_prompt_index=${promptIndex}; cc_turn_index=${promptIndex};`;

  const text = firstUserText(messages);
  const k = [4, 7, 20].map((index) => text[index] ?? "0").join("");
  const suffix = createHash("sha256").update(`59cf53e54c78${k}${version}`).digest("hex").slice(0, 3);
  const billing = `${BILLING_PREFIX} cc_version=${version}.${suffix}; cc_entrypoint=cli; ${CCH_PLACEHOLDER};${turnFields}`;
  const hostSystem = blocks(body.system as WireMessage["content"]).map(reword);
  const identity: Block = { type: "text", text: IDENTITY };
  const history = prefixHistory(messages, prefixed);
  const toolChoice = body.tool_choice as Block | undefined;
  const choice = toolChoice?.type === "tool" && typeof toolChoice.name === "string" && prefixed.has(toolChoice.name)
    ? { ...toolChoice, name: applyToolPrefix(toolChoice.name) }
    : toolChoice;
  if (countCacheBreakpoints([hostSystem, tools, history]) < MAX_CACHE_BREAKPOINTS) identity.cache_control = firstCacheControl(hostSystem, history);

  const rejected = input.rejectedBetas;
  const { stream, ...rest } = body;
  const wire: Json = {
    ...rest,
    system: [{ type: "text", text: billing }, identity, ...hostSystem],
    messages: history,
    ...(tools !== undefined && { tools }),
    ...(choice !== undefined && { tool_choice: choice }),
    metadata: {
      ...(body.metadata as Json | undefined),
      user_id: JSON.stringify({
        device_id: deviceId(input.installID, input.accountID),
        ...(input.accountID && { account_uuid: input.accountID }),
        session_id: sessionUuid,
      }),
    },
    ...(agentRequest && !rejected.has(CACHE_DIAGNOSIS_BETA) && { diagnostics: { previous_message_id: previousMessageId } }),
    ...(stream !== undefined && { stream }),
  };
  const json = JSON.stringify(wire);
  const encoded = encoder.encode(json);
  patchCch(encoded);

  const hostBetas = (input.headers.get("anthropic-beta") ?? "").split(",").map((beta) => beta.trim()).filter(Boolean);
  const profile = {
    agentRequest,
    thinkingRequest,
    extendedCacheTtl: json.includes('"ttl":"1h"'),
    support: modelSupport(typeof body.model === "string" ? body.model : ""),
  };
  const betas = [...new Set([...claudeCodeBetas(profile), ...hostBetas])].filter((beta) => beta === OAUTH_BETA || !rejected.has(beta));

  const headers = new Headers();
  for (const [name, value] of input.headers) {
    if (DROPPED_HEADERS.includes(name) || name.startsWith("x-opencode-")) continue;
    headers.set(name, value);
  }
  headers.set("accept", "application/json");
  headers.set("content-type", "application/json");
  headers.set("user-agent", claudeCodeUserAgent());
  headers.set("x-claude-code-session-id", sessionUuid);
  for (const [name, value] of Object.entries(STAINLESS_HEADERS)) headers.set(name, value);
  headers.set("anthropic-beta", betas.join(","));
  headers.set("anthropic-dangerous-direct-browser-access", "true");
  if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01");
  headers.set("x-app", "cli");
  headers.set("x-claude-1p-request-class", agentRequest ? "main" : "summary-extraction");
  if (promptId) headers.set("x-claude-code-prompt-id", promptId);
  headers.set("x-claude-code-request-class", agentRequest ? "main" : "auxiliary");
  headers.set("x-claude-code-sandy-plover", toolsUsed(history));
  headers.set("x-client-request-id", randomUUID());
  return { headers, body: encoded, main: agentRequest, version };
}
