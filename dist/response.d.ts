import type { TurnState } from "./request.js";
/**
 * Returns the response OpenCode should read. `onTurn` receives the request and
 * message ids once the body has been read, so the next request can refer to them.
 */
export declare function rewriteResponse(response: Response, onTurn?: (turn: TurnState) => void): Promise<Response>;
/** `anthropic-beta` values a 400 names as unexpected; never the OAuth beta the token authenticates with. */
export declare function rejectedBetas(message: string): string[];
