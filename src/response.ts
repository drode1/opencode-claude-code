// Restores OpenCode's tool names in Claude responses and reads the facts the
// next request of the conversation reports back (`cc_prev_req`, `diagnostics`).
import { OAUTH_BETA, stripToolPrefix } from "./fingerprint.js";
import type { TurnState } from "./request.js";

/** Wire shapes read here; every field is checked before use. */
interface ContentBlock {
  type?: unknown;
  name?: unknown;
}

interface WireEvent {
  type?: unknown;
  id?: unknown;
  message?: { id?: unknown };
  content_block?: ContentBlock;
  content?: unknown;
}

function stripToolUse(block: ContentBlock | undefined): boolean {
  if (block?.type !== "tool_use" || typeof block.name !== "string") return false;
  const name = stripToolPrefix(block.name);
  if (name === block.name) return false;
  block.name = name;
  return true;
}

/** Rewrites one SSE line; lines that cannot name a tool or the message are passed through untouched. */
function rewriteLine(line: string, turn: TurnState): string {
  if (!line.startsWith("data:")) return line;
  const toolStart = line.includes('"content_block_start"') && line.includes('"tool_use"');
  const messageStart = line.includes('"message_start"');
  if (!toolStart && !messageStart) return line;
  let event: WireEvent;
  try {
    event = JSON.parse(line.slice(5));
  } catch {
    return line;
  }
  if (event.type === "message_start" && typeof event.message?.id === "string") turn.messageId = event.message.id;
  if (event.type === "content_block_start" && stripToolUse(event.content_block)) return `data: ${JSON.stringify(event)}`;
  return line;
}

function sseRewriter(turn: TurnState): TransformStream<string, string> {
  let pending = "";
  return new TransformStream({
    transform(chunk, controller) {
      pending += chunk;
      const end = pending.lastIndexOf("\n");
      if (end === -1) return;
      controller.enqueue(pending.slice(0, end + 1).split("\n").map((line) => rewriteLine(line, turn)).join("\n"));
      pending = pending.slice(end + 1);
    },
    flush(controller) {
      if (pending) controller.enqueue(rewriteLine(pending, turn));
    },
  });
}

/**
 * Returns the response OpenCode should read. `onTurn` receives the request and
 * message ids once the body has been read, so the next request can refer to them.
 */
export async function rewriteResponse(response: Response, onTurn?: (turn: TurnState) => void): Promise<Response> {
  if (!response.ok || !response.body) return response;
  const turn: TurnState = { requestId: response.headers.get("request-id") ?? undefined };
  const type = response.headers.get("content-type") ?? "";
  const init = { status: response.status, statusText: response.statusText, headers: new Headers(response.headers) };
  init.headers.delete("content-length");
  init.headers.delete("content-encoding");
  if (type.includes("text/event-stream")) {
    const body = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(sseRewriter(turn))
      .pipeThrough(new TransformStream<string, string>({ flush: () => onTurn?.(turn) }))
      .pipeThrough(new TextEncoderStream());
    return new Response(body, init);
  }
  if (!type.includes("application/json")) return response;
  const message: WireEvent = await response.json();
  if (Array.isArray(message.content)) message.content.forEach(stripToolUse);
  if (typeof message.id === "string") turn.messageId = message.id;
  onTurn?.(turn);
  return new Response(JSON.stringify(message), init);
}

/** `anthropic-beta` values a 400 names as unexpected; never the OAuth beta the token authenticates with. */
export function rejectedBetas(message: string): string[] {
  const listed = /Unexpected value\(s\) (.+?) for the `anthropic-beta` header/i.exec(message)?.[1];
  if (!listed) return [];
  return Array.from(listed.matchAll(/`([^`]+)`/g), (match) => match[1]!).filter((beta) => beta !== OAUTH_BETA);
}
