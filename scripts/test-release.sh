#!/usr/bin/env bash
# scripts/check-release.sh が、公開してはいけないタグを断ることを、使い捨てのリポジトリで確かめる。
# macOS 標準の bash 3.2 でも動く書き方にしている。
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
fail() {
  echo "失敗: $1" >&2
  cat "$work/out" >&2 2>/dev/null || true
  exit 1
}

mkdir -p "$work/repo/scripts"
cp "$root/scripts/check-release.sh" "$work/repo/scripts/"
cd "$work/repo"
in_git() { git -c user.name=x -c user.email=x@example.com -c commit.gpgsign=false "$@" >/dev/null; }
in_git init --quiet

write() { # 引数: package.json の版 CHANGELOG.md の中身。main にあるコミットにする
  printf '{\n  "name": "kasasagi",\n  "version": "%s",\n  "private": true\n}\n' "$1" >package.json
  printf '# 変更履歴\n\n%b' "$2" >CHANGELOG.md
  in_git add . && in_git commit --quiet --allow-empty --message x
  in_git update-ref refs/remotes/origin/main HEAD
}
expect() { # 引数: 終了コード 出るはずの文 タグ…
  local code=0 want=$1 text=$2
  shift 2
  scripts/check-release.sh "$@" >"$work/out" 2>&1 || code=$?
  [ "$code" = "$want" ] || fail "終了コードが $want でなく $code: $*"
  grep -qF -e "$text" "$work/out" || fail "「$text」が出ない: $*"
}

write 1.2.3 '## 1.2.3(2027-01-31)\n\n- 直した\n\n## 1.2.2(2027-01-01)\n\n- 前の版\n'
expect 0 "OK: v1.2.3" v1.2.3
for tag in 1.2.3 v1.2 v1.2.3-rc.1 v01.2.3 'v1.2.3;id' 'v1.2.3 ' ''; do expect 1 "v1.2.3 の形ではありません" "$tag"; done
expect 1 "タグの名前を 1 つ" v1.2.3 v1.2.2
expect 1 "タグは 1.2.2、package.json の版は 1.2.3 です" v1.2.2

# main に入っていないコミット
in_git commit --quiet --allow-empty --message y
expect 1 "main に入っていません" v1.2.3
# main の途中のコミットは、main に入っている
write 1.2.3 '## 1.2.3(2027-01-31)\n\n- 直した\n'
in_git commit --quiet --allow-empty --message z
in_git update-ref refs/remotes/origin/main HEAD
in_git reset --quiet --hard HEAD~1
expect 0 "OK: v1.2.3" v1.2.3
in_git update-ref -d refs/remotes/origin/main
expect 1 "main に入っていません" v1.2.3

# CHANGELOG.md の漏れ
write 1.2.3 '## 1.2.2(2027-01-01)\n\n- 前の版\n'
expect 1 "1.2.3 の項目がありません" v1.2.3
write 1.2.3 '## 1.2.30(2027-01-31)\n\n- 違う版\n'
expect 1 "1.2.3 の項目がありません" v1.2.3
write 1.2.3 '## 1.2.3(未公開)\n\n- 直した\n'
expect 1 "公開する日付がありません" v1.2.3
write 1.2.3 '## 1.2.3(2027-01-31)\n\n## 1.2.2(2027-01-01)\n\n- 前の版\n'
expect 1 "内容がありません" v1.2.3
echo "OK: 公開してはいけないタグを断る"

# 今の package.json と CHANGELOG.md が、読める形で書いてあること。日付は、公開の日に入れる
version=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$root/package.json")
grep -Eq "^## ${version//./\\.}\((未公開|20[0-9]{2}-[01][0-9]-[0-3][0-9])\)$" "$root/CHANGELOG.md" ||
  fail "CHANGELOG.md に、今の版 $version の見出しがない"
echo "OK: 今の版が CHANGELOG.md にある"
