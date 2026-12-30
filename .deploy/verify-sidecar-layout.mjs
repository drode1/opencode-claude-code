import { execFileSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

function option(name) {
  const index = process.argv.indexOf(name)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a path`)
  return value
}

const root = option("--root") === undefined
  ? join(fileURLToPath(new URL(".", import.meta.url)), "..")
  : resolve(option("--root"))
const matrixPath = option("--matrix") === undefined
  ? join(root, ".deploy", "sidecar-platform-matrix.json")
  : resolve(option("--matrix"))
const archive = option("--archive")
const matrix = JSON.parse(readFileSync(matrixPath, "utf8"))

for (const entry of matrix) {
  const path = join(root, "dist", "sidecar", entry.platform, entry.binary)
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) throw new Error(`Missing sidecar artifact: ${path}`)
  if (!entry.platform.startsWith("win32-") && (stat.mode & 0o111) === 0) {
    throw new Error(`Sidecar is not executable: ${path}`)
  }
}
if (archive) {
  const entries = new Set(execFileSync("tar", ["-tzf", resolve(archive)], { encoding: "utf8" }).split(/\r?\n/).filter(Boolean))
  for (const entry of matrix) {
    const path = `package/dist/sidecar/${entry.platform}/${entry.binary}`
    if (!entries.has(path)) throw new Error(`Archive is missing sidecar: ${path}`)
  }
}
console.log(`Verified ${matrix.length} sidecar artifacts`)
