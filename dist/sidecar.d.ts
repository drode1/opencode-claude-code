export declare function resolveSidecarPath(): string;
/** Runs the bounded deterministic Rust operation and preserves the input buffer contract. */
export declare function patchCchWithSidecar(body: Uint8Array): Promise<boolean>;
