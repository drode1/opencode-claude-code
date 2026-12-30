#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

source_commit=$(git rev-parse HEAD)
main_ref=refs/heads/main
dist_ref=refs/heads/opencode-dist
main_tip=$(git ls-remote --exit-code --refs origin "$main_ref" | cut -f1)
[[ "$source_commit" == "$main_tip" ]] || exit 0

if [[ -n "${PREBUILT_DIST_DIR:-}" ]]; then
	[[ -d "$PREBUILT_DIST_DIR" ]] || exit 1
	npm run build
	rm -rf -- dist/sidecar
	mkdir -p dist/sidecar
	cp -R "$PREBUILT_DIST_DIR/." dist/sidecar/
else
	npm run package:build
fi
node .deploy/verify-sidecar-layout.mjs
test -s dist/index.js
sidecar=$(find dist/sidecar -type f -name "claude-code-sidecar*" ! -path "*/win32-*/*" -print -quit)
test -n "$sidecar"
test -x "$sidecar"
pack_dir=$(mktemp -d)
archive=$(npm pack --ignore-scripts --pack-destination "$pack_dir")
archive="$pack_dir/$archive"
npm run package:check -- --archive "$archive"
rm -rf -- "$pack_dir"

parents=()
if previous=$(git ls-remote --exit-code --refs origin "$dist_ref"); then
	git fetch --no-tags origin "$dist_ref"
	parents=(-p "$(git rev-parse FETCH_HEAD)")
else
	[[ $? == 2 ]] || exit 1
fi

staging=$(mktemp -d)
trap 'rm -f -- "$staging/index"; rmdir -- "$staging"' EXIT
export GIT_INDEX_FILE="$staging/index"
git read-tree --empty

manifest=$(node --input-type=module --eval '
import { readFileSync } from "node:fs";
const { scripts, devDependencies, ...manifest } = JSON.parse(readFileSync("package.json", "utf8"));
console.log(JSON.stringify(manifest, null, 2));
')
blob=$(git hash-object -w --stdin <<<"$manifest")
git update-index --add --cacheinfo "100644,$blob,package.json"
for path in README.md CHANGELOG.md; do
	blob=$(git hash-object -w -- "$path")
	git update-index --add --cacheinfo "100644,$blob,$path"
done
while IFS= read -r -d '' path; do
	blob=$(git hash-object -w -- "$path")
	mode=100644
	[[ "$path" == dist/sidecar/* ]] && mode=100755
	git update-index --add --cacheinfo "$mode,$blob,$path"
done < <(find dist -type f -print0 | sort -z)
tree=$(git write-tree)
if [[ -n "${previous:-}" && "$(git rev-parse 'FETCH_HEAD^{tree}')" == "$tree" ]] &&
	[[ "$(git show -s --format=%b FETCH_HEAD)" == "Source: $source_commit" ]]; then
	exit 0
fi

main_tip=$(git ls-remote --exit-code --refs origin "$main_ref" | cut -f1)
[[ "$source_commit" == "$main_tip" ]] || exit 0
package_commit=$(git -c user.name='Claude Code OAuth CI' -c user.email='claude-code-ci@noreply.invalid' \
	commit-tree "$tree" "${parents[@]}" -m 'Собрал пакет OpenCode Claude Code OAuth' -m "Source: $source_commit")
git push origin "$package_commit:$dist_ref"
