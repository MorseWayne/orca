#!/usr/bin/env bash
# Run from the checkout root on Linux x64. Only the upstream packer's allowlist
# and the explicit, non-profile files below may enter the archive.
set -euo pipefail
[[ $(uname -sm) == 'Linux x86_64' && $EUID != 0 ]]
scripts=config/scripts/orcad-distribution/server-artifact
out="$PWD/out/worker-policy-server"
name=orca-server-linux-x64.tar.gz
work=$(mktemp -d /tmp/orca-ci.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT

pack() {
  local top install
  export SOURCE_DATE_EPOCH
  SOURCE_DATE_EPOCH=$(git log -1 --format=%ct)
  node "$scripts/pack-orcad-server-artifact.mjs" --template out/orcad-template \
    --target linux-x64-glibc --expected-runtime node --out-dir "$work"
  (cd "$work" && sha256sum -c "$name.sha256")
  tar -xzf "$work/$name" -C "$work"
  top="orca-server-$(node -p 'require("./package.json").version')-linux-x64"
  install="$work/$top"
  test -x "$install/bin/orca-ide"
  ln -s orca-ide "$install/bin/orca"
  for entry in orcad-server.js daemon-entry.js out/cli/index.js bin/orca-terminal-host \
    bin/orca-provider-exec node_modules/node-pty/build/Release/pty.node \
    node_modules/@parcel/watcher/watcher.node; do
    test -s "$install/orcad/$entry" || { echo "Missing $entry" >&2; exit 1; }
  done
  test -s "$install/orcad/out/mobile-web/manifest.json"
  test -s "$install/orcad/out/mobile-web/index.html"
  for marker in ORCA_WORKER_POLICY_MODE ORCA_WORKER_COORDINATOR_WORKTREE settings.workerRoutes; do
    grep -aFq "$marker" "$install/orcad/orcad-server.js" || { echo "Missing $marker" >&2; exit 1; }
  done
  mkdir "$install/policy"
  cp docs/worker-policy-acceptance.zh.md docs/runtime-worker-policy.md docs/linux-server.zh.md "$install/policy/"
  git rev-parse HEAD > "$install/SOURCE_COMMIT"
  node --input-type=commonjs - "$work/check.cjs" "$install/policy" <<'NODE'
const fs = require('node:fs')
const { buildSync } = require('esbuild')
const options = { bundle: true, platform: 'node', format: 'cjs', target: 'node24' }
const dir = 'src/main/runtime/orchestration/policy'
buildSync({ ...options, entryPoints: [dir + '/route-admin.ts'], outfile: process.argv[3] + '/route-admin.cjs' })
buildSync({ ...options, entryPoints: [dir + '/worker-policy.ts'], outfile: process.argv[2] })
const sample = fs.readFileSync('docs/runtime-worker-policy.md', 'utf8').match(/^```yaml\n([\s\S]*?)^```/m)?.[1]
if (!sample) throw new Error('Missing documented policy example')
require(process.argv[2]).parseWorkerPolicy(sample)
fs.writeFileSync(process.argv[3] + '/worker-policy.example.yaml', sample)
NODE
  "$install"/runtimes/node-*/bin/node --check "$install/policy/route-admin.cjs"
  tar --sort=name --mtime="@$SOURCE_DATE_EPOCH" --owner=0 --group=0 --numeric-owner \
    -C "$work" -czf "$work/final.tar.gz" "$top"
  mkdir -p "$out"
  cp "$work/final.tar.gz" "$out/$name"
  cp docs/linux-server.zh.md "$out/"
  (cd "$out" && sha256sum "$name" > "$name.sha256" && sha256sum -c "$name.sha256")
}

smoke() {
  (cd "$out" && sha256sum -c "$name.sha256")
  # Keep synthetic pairing URLs and terminal handles out of logs, including error paths.
  local result=0
  env -i GITHUB_SHA="${GITHUB_SHA:-$(git rev-parse HEAD)}" HOME="$work" TMPDIR="$work" PATH="/usr/bin:/bin" SHELL=/bin/bash LANG=C.UTF-8 \
    ORCA_BACKGROUND_LAUNCH=1 "$(command -v node)" "$scripts/smoke-orcad-server-artifact.mjs" \
    --archive "$out/$name" --worker-policy >"$work/log" 2>&1 || result=$?
  if (( result != 0 )); then
    echo "Server smoke failed (exit $result). Last completed checks:"
    grep -oE '^PASS (checksum|orca-terminal-host|serve --recipe-json|a second profile paired|smoke terminal)' "$work/log" || true
    grep -oE 'listen EPERM|EPERM|ENOENT|EADDRINUSE|EACCES|ETIMEDOUT|GLIBC_[0-9.]+' "$work/log" | sort -u || true
    exit "$result"
  fi
  echo 'PASS checksum, bundled CLI, loopback serve, paired status and terminal host'
}

case "${1:-}" in
  pack) pack ;;
  smoke) smoke ;;
  *) echo 'Expected pack or smoke' >&2; exit 2 ;;
esac
