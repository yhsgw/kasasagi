#!/usr/bin/env bash
# できているパッケージを入れて、コンテナを使わずに動かす。引数は .tgz の場所。
# 毎回捨てられる CI の macOS(.github/workflows/macos.yml)で使う。依存と、Playwright のブラウザは、先に入れておく。
# 1 つが失敗しても残りを動かし、最後にまとめて失敗にする。Linux だけで動かすものは docs/development.md にある。
# macOS 標準の bash 3.2 でも動く書き方にしている。
set -euo pipefail
cd "$(dirname "$0")/.."

[ $# = 1 ] && [ -f "$1" ] || {
  echo "使い方: scripts/test-macos.sh <パッケージの .tgz>" >&2
  exit 2
}
# 期待値は日本語
export KASASAGI_LANG=ja NO_COLOR=1
KASASAGI_TGZ=$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")
export KASASAGI_TGZ

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

checks() {
  local failed=0
  node --test --test-reporter=spec test/package/installed.test.ts || failed=1

  mkdir "$work/入れた 場所"
  (cd "$work/入れた 場所" && npm install --offline --no-audit --no-fund "$KASASAGI_TGZ") || return 1
  export KASASAGI_PACKAGE="$work/入れた 場所/node_modules/kasasagi/bin/kasasagi.js"
  npm run -s test:server -- test/server/start.test.ts || failed=1
  npm run -s test:e2e -- start.spec.ts open.spec.ts create.spec.ts outside.spec.ts shortcuts.spec.ts || failed=1
  return "$failed"
}

# CI の記録はだれでも見られる。失敗の文には URL や比べた値が出るので、token と同じ長さ以上の文字の並びを伏せる
checks 2>&1 | perl -pe 'BEGIN { $| = 1 } s/[A-Za-z0-9_-]{32,}/(伏せた値)/g'
