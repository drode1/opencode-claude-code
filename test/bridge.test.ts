import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildClaudeCodeRequest, patchCch } from "../dist/request.js";
import { patchCchWithSidecar, resolveSidecarPath } from "../dist/sidecar.js";

test("dist runtime invokes the packaged Rust patch-cch sidecar", async () => {
  const executable = process.platform === "win32" ? "claude-code-sidecar.exe" : "claude-code-sidecar";
  const packaged = join(process.cwd(), "dist", "sidecar", `${process.platform}-${process.arch}`, executable);
  const previous = process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
  delete process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
  try {
    assert.equal(existsSync(packaged), true, `missing packaged sidecar: ${packaged}`);
    assert.equal(resolveSidecarPath(), packaged);

    const body = new TextEncoder().encode(
      '{"system":[{"type":"text","text":"x-anthropic-billing-header: cch=00000;"}]}',
    );
    const patched = await patchCch(body);
    assert.equal(patched, true);
    const text = new TextDecoder().decode(body);
    assert.match(text, /cch=[0-9a-f]{5}/);
    assert.doesNotMatch(text, /cch=00000/);
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
    else process.env.OPENCODE_CLAUDE_CODE_SIDECAR = previous;
  }
});

test("runtime fails when the configured Rust sidecar is absent", async () => {
  const previous = process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
  process.env.OPENCODE_CLAUDE_CODE_SIDECAR = join(process.cwd(), "dist", "sidecar", "missing-sidecar");
  try {
    await assert.rejects(
      patchCchWithSidecar(new TextEncoder().encode('{"messages":[]}')),
      /sidecar failed to start|sidecar is unavailable/,
    );
    await assert.rejects(
      buildClaudeCodeRequest({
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
