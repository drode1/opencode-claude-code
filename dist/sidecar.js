import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const PROTOCOL = "v1";
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
function executableName() {
    return process.platform === "win32" ? "claude-code-sidecar.exe" : "claude-code-sidecar";
}
export function resolveSidecarPath() {
    const configured = process.env.OPENCODE_CLAUDE_CODE_SIDECAR?.trim();
    if (configured)
        return configured;
    const moduleDirectory = dirname(fileURLToPath(import.meta.url));
    const packaged = join(moduleDirectory, "sidecar", `${process.platform}-${process.arch}`, executableName());
    if (existsSync(packaged))
        return packaged;
    const localDebug = join(moduleDirectory, "..", "rust", "claude-code-core", "target", "debug", executableName());
    if (existsSync(localDebug))
        return localDebug;
    throw new Error("opencode-claude-code Rust sidecar is unavailable; set OPENCODE_CLAUDE_CODE_SIDECAR or install a package containing the platform binary");
}
function encode(value) {
    return Buffer.from(value).toString("base64");
}
function decode(value) {
    return Buffer.from(value, "base64");
}
function parseResponse(output) {
    const lines = output.trimEnd().split(/\r?\n/);
    if (lines.length !== 1)
        throw new Error("opencode-claude-code sidecar returned an invalid response");
    const fields = lines[0].split("\t");
    if (fields[0] !== PROTOCOL || fields.length !== 3) {
        throw new Error("opencode-claude-code sidecar returned an invalid protocol response");
    }
    if (fields[1] === "error") {
        throw new Error("opencode-claude-code Rust sidecar rejected the request");
    }
    if (fields[1] !== "ok" && fields[1] !== "unchanged") {
        throw new Error("opencode-claude-code sidecar returned an invalid result");
    }
    return { patched: fields[1] === "ok", body: decode(fields[2]) };
}
/** Runs the bounded deterministic Rust operation and preserves the input buffer contract. */
export async function patchCchWithSidecar(body) {
    const child = spawn(resolveSidecarPath(), [], { stdio: ["pipe", "pipe", "pipe"] });
    return await new Promise((resolve, reject) => {
        let output = "";
        let settled = false;
        const fail = (error) => {
            if (settled)
                return;
            settled = true;
            child.kill();
            reject(error);
        };
        child.on("error", () => fail(new Error("opencode-claude-code Rust sidecar failed to start")));
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
            output += chunk;
            if (Buffer.byteLength(output, "utf8") > MAX_OUTPUT_BYTES) {
                fail(new Error("opencode-claude-code sidecar response is too large"));
            }
        });
        child.stderr.resume();
        child.on("close", (code) => {
            if (settled)
                return;
            if (code !== 0) {
                fail(new Error("opencode-claude-code Rust sidecar exited unexpectedly"));
                return;
            }
            try {
                const result = parseResponse(output);
                if (result.body.byteLength !== body.byteLength) {
                    throw new Error("opencode-claude-code sidecar changed the request body length");
                }
                body.set(result.body);
                settled = true;
                resolve(result.patched);
            }
            catch (error) {
                settled = true;
                reject(error instanceof Error ? error : new Error("invalid sidecar response"));
            }
        });
        child.stdin.end(`${PROTOCOL}\tpatch-cch\t${encode(body)}\n`);
    });
}
