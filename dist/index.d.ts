import type { OAuthCredential } from "./oauth.js";
type Credential = OAuthCredential | {
    type: "key" | "external";
};
interface Context {
    integration: {
        transform(callback: (editor: {
            method: {
                update(input: {
                    integrationID: string;
                    method: {
                        id: string;
                        type: "oauth";
                        label: string;
                    };
                    authorize: () => Promise<unknown>;
                    refresh: (credential: OAuthCredential) => Promise<OAuthCredential>;
                    label: (credential: OAuthCredential) => string | undefined;
                }): void;
            };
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
        hook<K extends keyof Hooks>(name: K, handler: Hooks[K], options: {
            providerID: string;
        }): Promise<unknown>;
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
export interface Runtime {
    installID: string;
    /** Account of the signed-in Claude login that owns `token`, when known. */
    accountID(token: string): Promise<string | undefined>;
    fetch: (request: Request) => Promise<Response>;
}
export declare function createClaudeCode(runtime: Runtime): {
    request(event: RequestEvent): Promise<void>;
    response(event: ResponseEvent): Promise<void>;
};
declare const _default: {
    id: string;
    setup(ctx: Context): Promise<void>;
};
export default _default;
