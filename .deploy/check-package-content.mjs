import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

function option(name) {
  const index = process.argv.indexOf(name)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a path`)
  return value
}

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const root = resolve(option("--root") ?? repositoryRoot)
const matrix = resolve(option("--matrix") ?? join(root, ".deploy", "sidecar-platform-matrix.json"))
let archive = option("--archive")
let temporaryDirectory

try {
  if (!archive) {
    temporaryDirectory = mkdtempSync(join(tmpdir(), "opencode-package-content-"))
    execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", [
      "pack",
      "--ignore-scripts",
      "--pack-destination",
      temporaryDirectory,
    ], { cwd: root, stdio: "inherit" })
    const archives = readdirSync(temporaryDirectory).filter((name) => name.endsWith(".tgz"))
    if (archives.length !== 1) {
      throw new Error(`Expected exactly one npm package archive, found ${archives.length}`)
    }
    archive = join(temporaryDirectory, archives[0])
  }

  execFileSync(process.execPath, [
    join(repositoryRoot, ".deploy", "verify-sidecar-layout.mjs"),
    "--root",
    root,
    "--matrix",
    matrix,
    "--archive",
    resolve(archive),
  ], { cwd: repositoryRoot, stdio: "inherit" })
  console.log(`Verified package contents: ${resolve(archive)}`)
} finally {
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true })
}
