#!/usr/bin/env bash
# 公開してよいタグかを確かめる。.github/workflows/release.yml が、作る前に動かす。引数はタグの名前。
# 間違いを防ぐためのもので、リポジトリの外は見ない。
# macOS 標準の bash 3.2 でも動く書き方にしている。
set -euo pipefail
cd "$(dirname "$0")/.."

fail() {
  echo "公開できません: $1" >&2
  exit 1
}

[ $# = 1 ] || fail "引数に、タグの名前を 1 つ指定してください"
tag=$1
[[ $tag =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail "タグの名前が v1.2.3 の形ではありません"
version=${tag#v}

written=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' package.json)
[ "$written" = "$version" ] || fail "タグは $version、package.json の版は $written です"

# 見出しは「## 1.2.3(2027-01-31)」の形。日付のない版は、まだ出さない版として扱う
section=$(awk -v want="## $version(" '
  /^## / { inside = (index($0, want) == 1); if (inside) print; next }
  inside && NF { print }
' CHANGELOG.md)
[ -n "$section" ] || fail "CHANGELOG.md に $version の項目がありません"
heading=$(echo "$section" | head -n 1)
[[ ${heading#"## $version"} =~ ^\(20[0-9]{2}-[01][0-9]-[0-3][0-9]\)$ ]] ||
  fail "CHANGELOG.md の $version に、公開する日付がありません: $heading"
[ "$(echo "$section" | wc -l)" -gt 1 ] || fail "CHANGELOG.md の $version に、内容がありません"

git merge-base --is-ancestor HEAD refs/remotes/origin/main 2>/dev/null ||
  fail "このコミットは、main に入っていません"

echo "OK: $tag は、main にあり、版と CHANGELOG.md が合っています"
