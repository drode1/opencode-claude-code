import assert from "node:assert/strict";
import { chmod, cp, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { pathToFileURL } from "node:url";

async function loadIsolatedDist() {
  const temporary = await mkdtemp(join(tmpdir(), "opencode-claude-code-bridge-"));
  const isolatedDist = join(temporary, "dist");
  await cp(join(process.cwd(), "dist"), isolatedDist, { recursive: true });

  assert.equal(existsSync(join(temporary, "rust")), false);
  assert.equal(existsSync(join(isolatedDist, "xxhash64.js")), false);
  assert.equal(existsSync(join(isolatedDist, "xxhash64.d.ts")), false);

  const suffix = `?bridge-smoke-${Date.now()}-${Math.random()}`;
  const request = await import(`${pathToFileURL(join(isolatedDist, "request.js"))}${suffix}`);
  const sidecar = await import(`${pathToFileURL(join(isolatedDist, "sidecar.js"))}${suffix}`);
  return {
    temporary,
    isolatedDist,
    request,
    sidecar,
    cleanup: () => rm(temporary, { recursive: true, force: true }),
  };
}

async function invokeRustSidecar(executable: string, body: Uint8Array): Promise<Uint8Array> {
  const child = spawn(executable, [], { stdio: ["pipe", "pipe", "pipe"] });
  return await new Promise<Uint8Array>((resolve, reject) => {
    let output = "";
    let settled = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(error);
    };

    child.on("error", () => fail(new Error("packaged Rust sidecar failed to start")));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr.resume();
    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) {
        fail(new Error(`packaged Rust sidecar exited with ${code}`));
        return;
      }
      try {
        const lines = output.trimEnd().split(/\r?\n/);
        if (lines.length !== 1) throw new Error("packaged Rust sidecar returned multiple responses");
        const fields = lines[0].split("\t");
        if (fields[0] !== "v1" || fields[1] !== "ok" || fields.length !== 3) {
          throw new Error("packaged Rust sidecar returned an invalid response");
        }
        settled = true;
        resolve(Buffer.from(fields[2], "base64"));
      } catch (error) {
        fail(error instanceof Error ? error : new Error("invalid packaged sidecar response"));
      }
    });

    child.stdin.end(`v1\tpatch-cch\t${Buffer.from(body).toString("base64")}\n`);
  });
}

async function fakeSidecar(output: string, exitCode = 0): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), "opencode-claude-code-sidecar-"));
  const path = join(directory, "fake-sidecar.mjs");
  await writeFile(path, `#!/usr/bin/env node\nprocess.stdin.resume(); process.stdin.on("end", () => { process.stdout.write(${JSON.stringify(output)}); process.exit(${exitCode}); });\n`);
  await chmod(path, 0o755);
  return { path, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

test("isolated dist runtime invokes the selected packaged Rust sidecar", async (t) => {
  const isolated = await loadIsolatedDist();
  t.after(() => isolated.cleanup());

  const executable = process.platform === "win32" ? "claude-code-sidecar.exe" : "claude-code-sidecar";
  const packaged = join(isolated.isolatedDist, "sidecar", `${process.platform}-${process.arch}`, executable);
  assert.equal(await stat(packaged).then((entry) => entry.isFile()), true, `missing packaged sidecar: ${packaged}`);
  assert.equal(await realpath(isolated.sidecar.resolveSidecarPath()), await realpath(packaged));

  const input = new TextEncoder().encode(
    '{"system":[{"type":"text","text":"x-anthropic-billing-header: cch=00000;"}]}',
  );
  const rustBody = await invokeRustSidecar(packaged, input);
  const distBody = new Uint8Array(input);
  assert.equal(await isolated.request.patchCch(distBody), true);
  assert.deepEqual(Array.from(distBody), Array.from(rustBody));

  const text = new TextDecoder().decode(distBody);
  const cch = text.match(/cch=([0-9a-f]{5})/)?.[1];
  assert.match(cch ?? "", /^[0-9a-f]{5}$/);
  assert.notEqual(cch, "00000");
});

test("isolated dist runtime rejects a missing packaged binary", async (t) => {
  const isolated = await loadIsolatedDist();
  t.after(() => isolated.cleanup());

  const previous = process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
  process.env.OPENCODE_CLAUDE_CODE_SIDECAR = join(isolated.temporary, "missing-sidecar");
  try {
    await assert.rejects(
      isolated.request.patchCch(new TextEncoder().encode('{"messages":[]}')),
      /sidecar failed to start|sidecar is unavailable/,
    );
    await assert.rejects(
      isolated.request.buildClaudeCodeRequest({
        headers: new Headers(),
        body: { messages: [] },
        sessionID: "ses_missing-sidecar",
        installID: "install",
        rejectedBetas: new Set(),
      }),
      /sidecar failed to start|sidecar is unavailable/,
    );
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
    else process.env.OPENCODE_CLAUDE_CODE_SIDECAR = previous;
  }
});

test("sidecar protocol errors and non-zero exits fail the async bridge", async (t) => {
  if (process.platform === "win32") {
    t.skip("the executable test double uses a POSIX shebang");
    return;
  }

  const isolated = await loadIsolatedDist();
  const invalidProtocol = await fakeSidecar("v1\tinvalid\tAA==\n");
  const errorResponse = await fakeSidecar("v1\terror\tZXJyb3I=\n");
  const nonZero = await fakeSidecar("", 23);
  t.after(async () => {
    await isolated.cleanup();
    await Promise.all([invalidProtocol.cleanup(), errorResponse.cleanup(), nonZero.cleanup()]);
  });

  const previous = process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
  try {
    process.env.OPENCODE_CLAUDE_CODE_SIDECAR = invalidProtocol.path;
    await assert.rejects(
      isolated.sidecar.patchCchWithSidecar(new TextEncoder().encode('{"messages":[]}')),
      /invalid result/,
    );

    process.env.OPENCODE_CLAUDE_CODE_SIDECAR = errorResponse.path;
    await assert.rejects(
      isolated.sidecar.patchCchWithSidecar(new TextEncoder().encode('{"messages":[]}')),
      /rejected the request/,
    );

    process.env.OPENCODE_CLAUDE_CODE_SIDECAR = nonZero.path;
    await assert.rejects(
      isolated.sidecar.patchCchWithSidecar(new TextEncoder().encode('{"messages":[]}')),
      /exited unexpectedly/,
    );
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
    else process.env.OPENCODE_CLAUDE_CODE_SIDECAR = previous;
  }
});