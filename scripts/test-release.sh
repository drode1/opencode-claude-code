#!/usr/bin/env bash
# Run the actual workflow block in a disposable repo. The tests on main must never run.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME="$tmp" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null RUNNER_TEMP="$tmp"
export GITHUB_OUTPUT="$tmp/output"
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.invalid
cd "$tmp"
sed -n '/^      - name: Test Claude packages/,/^      - name: Install locked/{ /^          /s/^          //p; }' \
  "$root/.github/workflows/github-release.yml" > check.sh
test -s check.sh
git init -q -b main repo
cd repo
mkdir test dist
for n in 1 2; do
  echo "if (require('../dist/index.js') !== $n) throw Error('wrong source')" > test/source.test.ts
  git add test
  git commit -qm "source $n"
  source=$(git rev-parse HEAD)
  if [ "$n" = 1 ]; then source1=$source; fi
  echo "module.exports = $n" > dist/index.js
  echo "{\"version\":\"1.0.$n\"}" > package.json
  git add dist package.json
  git commit -qm package -m "Source: $source"
  git tag "v1.0.$n"
done
echo "throw Error('main tests leaked')" > test/source.test.ts
git commit -qam unrelated
git update-ref refs/remotes/origin/main HEAD
: > "$GITHUB_OUTPUT"
TAG='' GITHUB_EVENT_NAME=schedule bash ../check.sh > ../log
test "$(grep -c '^Checking v' ../log)" = 2
git checkout -q --detach v1.0.1
: > "$GITHUB_OUTPUT"
TAG=v1.0.1 GITHUB_EVENT_NAME=schedule bash ../check.sh > ../log
test "$(grep -c '^Checking v' ../log)" = 2
test "$(grep -c '^sha=' "$GITHUB_OUTPUT")" = 1
grep -Fxq "sha=$source1" "$GITHUB_OUTPUT"
TAG=v1.0.1 GITHUB_EVENT_NAME=workflow_dispatch bash ../check.sh
git tag v1.0.3 origin/main
TAG='' GITHUB_EVENT_NAME=schedule bash ../check.sh > ../log
grep -q 'Skipping legacy tag without Source trailer: v1.0.3' ../log
