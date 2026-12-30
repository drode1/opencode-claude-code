import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));

async function isPresent(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

test("packed package imports dist and requires its packaged Rust sidecar", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "opencode-claude-code-package-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));

  await execFileAsync("npm", ["pack", "--ignore-scripts", "--pack-destination", temporary], { cwd: root });
  const archives = (await readdir(temporary)).filter((entry) => entry.endsWith(".tgz"));
  assert.equal(archives.length, 1, `expected one npm archive, found ${archives.join(", ")}`);

  const unpacked = join(temporary, "unpacked");
  await mkdir(unpacked);
  await execFileAsync("tar", ["-xzf", join(temporary, archives[0]!), "-C", unpacked]);
  const packageRoot = join(unpacked, "package");
  const packageDist = join(packageRoot, "dist");
  assert.equal(await isPresent(join(root, "src", "xxhash64.ts")), false, "JS XXH64 source runtime must be removed");
  assert.equal(await isPresent(join(packageDist, "xxhash64.js")), false, "published dist must not contain JS XXH64");
  assert.equal(await isPresent(join(packageDist, "xxhash64.d.ts")), false, "published dist must not expose JS XXH64 types");

  // Copy only the published dist. This makes the fallback at ../rust/target physically impossible.
  const isolatedRoot = join(temporary, "isolated");
  const isolatedDist = join(isolatedRoot, "dist");
  await mkdir(isolatedRoot);
  await cp(packageDist, isolatedDist, { recursive: true });
  assert.deepEqual(await readdir(isolatedRoot), ["dist"]);
  assert.equal(await isPresent(join(isolatedRoot, "rust")), false);

  const packagedIndex = await import(`${pathToFileURL(join(isolatedDist, "index.js"))}?package-smoke`);
  const packagedRequest = await import(`${pathToFileURL(join(isolatedDist, "request.js"))}?package-smoke`);
  const packagedSidecar = await import(`${pathToFileURL(join(isolatedDist, "sidecar.js"))}?package-smoke`);
  assert.equal(packagedIndex.default.id, "claude-code");

  const executable = process.platform === "win32" ? "claude-code-sidecar.exe" : "claude-code-sidecar";
  const expectedSidecar = join(isolatedDist, "sidecar", `${process.platform}-${process.arch}`, executable);
  assert.equal(await stat(expectedSidecar).then((entry) => entry.isFile()), true);

  const previous = process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
  try {
    delete process.env.OPENCODE_CLAUDE_CODE_SIDECAR;
    const selectedSidecar = await realpath(packagedSidecar.resolveSidecarPath());
    assert.equal(selectedSidecar, await realpath(expectedSidecar));
    assert.equal(selectedSidecar, await realpath(join(isolatedDist, "sidecar", `${process.platform}-${process.arch}`, executable)));

    const body = new TextEncoder().encode(
      '{"system":[{"type":"text","text":"x-anthropic-billing-header: cch=00000;"}]}',
    );
    assert.equal(await packagedRequest.patchCch(body), true);
    assert.match(new TextDecoder().decode(body), /cch=[0-9a-f]{5}/);
    assert.doesNotMatch(new TextDecoder().decode(body), /cch=00000/);

    // A JavaScript fallback would make this pass. Requiring rejection proves the dist request path
    // really awaits the configured executable and cannot silently bypass the sidecar.
    process.env.OPENCODE_CLAUDE_CODE_SIDECAR = join(temporary, "missing-sidecar");
    await assert.rejects(
      packagedRequest.patchCch(new TextEncoder().encode('{"messages":[]}')),
      /sidecar failed to start|sidecar is unavailable/,
    );
    await assert.rejects(
      packagedRequest.buildClaudeCodeRequest({
        headers: new Headers(),
        body: { messages: [] },
        sessionID: "ses_package-smoke",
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
