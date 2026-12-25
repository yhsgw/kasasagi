#!/usr/bin/env bash
# 実行用イメージと ./kasasagi を、利用者と同じようにホストから動かして確かめる。
set -euo pipefail
cd "$(dirname "$0")/.."

work=$(mktemp -d)
pid=
cleanup() {
  [ -n "$pid" ] && kill "$pid" 2>/dev/null && wait "$pid" 2>/dev/null
  rm -rf "$work"
}
trap cleanup EXIT

fail() { echo "失敗: $1" >&2; cat "$work"/log* >&2 2>/dev/null || true; exit 1; }
status() { curl -s -o "$work/body" -w '%{http_code}' "$@" || true; }

check() { # 引数: 名前 ポート オプション…
  local name=$1 port=$2 base url token revision owner bound i
  shift 2
  mkdir "$work/$name"
  cp examples/shop.kasasagi.json "$work/$name/モデル 1.kasasagi.json"
  ./kasasagi "$work/$name/モデル 1.kasasagi.json" --port "$port" "$@" >"$work/log-$name" 2>&1 &
  pid=$!
  url=
  for i in $(seq 1 600); do
    url=$(sed -n 's/.*\(http:[^ ]*\).*/\1/p' "$work/log-$name")
    [ -n "$url" ] && break
    kill -0 "$pid" 2>/dev/null || fail "$name: 起動しない"
    sleep 0.1
  done
  [ -n "$url" ] || fail "$name: URL が出ない"
  base=http://127.0.0.1:$port
  token=${url##*token=}

  [ "$(status "$base/")" = 200 ] || fail "$name: 画面が開けない"
  grep -q '<div id="root">' "$work/body" || fail "$name: 画面の内容が違う"
  [ "$(status "$base/api/model")" = 403 ] || fail "$name: トークンなしで読めてしまう"
  [ "$(status -H "x-kasasagi-token: $token" -H 'Host: evil.example' "$base/api/model")" = 403 ] || fail "$name: 別の Host で読めてしまう"
  [ "$(status -H "x-kasasagi-token: $token" "$base/api/model")" = 200 ] || fail "$name: モデルを読めない"

  # 図の位置だけを変えて保存し、ファイルに反映されることと、所有者を確かめる
  revision=$(sed -n 's/.*"revision":"\([0-9a-f]*\)".*/\1/p' "$work/body")
  sed -n 's/.*"model":\(.*\)}$/\1/p' "$work/body" | sed 's/"x":420/"x":421/' >"$work/model"
  printf '{"baseRevision":"%s","model":%s}' "$revision" "$(cat "$work/model")" >"$work/request"
  [ "$(status -X PUT -H "x-kasasagi-token: $token" -H "Origin: $base" --data-binary "@$work/request" "$base/api/model")" = 200 ] || fail "$name: 保存できない"
  [ "$(diff examples/shop.kasasagi.json "$work/$name/モデル 1.kasasagi.json" | grep -c '^>')" = 1 ] || fail "$name: 変わった行が 1 行でない"
  [ -O "$work/$name/モデル 1.kasasagi.json" ] || fail "$name: ファイルの所有者が実行した人でない"
  [ "$(ls -A "$work/$name" | wc -l | tr -d ' ')" = 1 ] || fail "$name: 余計なファイルが残っている"

  # CA 証明書のファイルが、コンテナの中から読めること。読めないと、つなぐ前に別のエラーになる
  if [ -n "${PGSSLROOTCERT:-}" ]; then
    printf '%s' '{"database":"postgresql","name":"x","schema":"public","connection":{"host":"127.0.0.1","port":"9","database":"x","user":"x","password":"","tls":"verify"}}' >"$work/request"
    [ "$(status -X POST -H "x-kasasagi-token: $token" -H "Origin: $base" --data-binary "@$work/request" "$base/api/import")" = 502 ] || fail "$name: 取り込みの応答が違う"
    grep -q '接続を断られました' "$work/body" || fail "$name: CA 証明書を読めない"
  fi

  # SQLite の取り込みは、権限を絞った別のプロセスで動く。読み取り専用のコンテナの中でも動くこと
  printf 'CREATE TABLE a (id integer primary key);' >"$work/schema.sql"
  [ "$(status -H "x-kasasagi-token: $token" -H "Origin: $base" -F database=sqlite -F name=x -F "file=@$work/schema.sql" "$base/api/import/files")" = 200 ] || fail "$name: SQLite のファイルを取り込めない"
  grep -q '"tables":\[{"name":"a"' "$work/body" || fail "$name: 取り込んだ内容が違う"

  # 127.0.0.1 以外で待ち受けていないこと(ss がある Linux だけで確かめる)
  if command -v ss >/dev/null; then
    bound=$(ss -Hltn "sport = :$port" | awk '{print $4}' | sort -u)
    [ "$bound" = "127.0.0.1:$port" ] || fail "$name: 待ち受けが 127.0.0.1 だけでない"
  fi

  kill "$pid"
  wait "$pid" 2>/dev/null || true
  pid=
  [ "$(status "$base/")" = 000 ] || fail "$name: 終了しても動き続けている"
  echo "OK: $name"
}

check "通常の起動" 5191
echo '-----BEGIN CERTIFICATE-----' >"$work/社内 CA.pem"
PGSSLROOTCERT="$work/社内 CA.pem" check "CA 証明書を指定した起動" 5194
PGSSLROOTCERT="$work/ない.pem" ./kasasagi examples/shop.kasasagi.json --port 5193 >"$work/log-ca" 2>&1 && fail "ない CA 証明書を受け付けてしまう"
grep -q 'CA 証明書のファイルがありません' "$work/log-ca" || fail "CA 証明書がない理由が出ない"
[ "$(uname -s)" = Linux ] && check "--local-db を付けた起動" 5192 --local-db
./kasasagi "$work/なし/x.kasasagi.json" >/dev/null 2>&1 && fail "ないフォルダを受け付けてしまう"
./kasasagi README.md --port 5193 >"$work/log-bad" 2>&1 && fail "違う種類のファイルを受け付けてしまう"
grep -q '.kasasagi.json で終わる' "$work/log-bad" || fail "断る理由が出ない"
echo "OK: 正しくない指定を断る"

# DB の種類ごとに、使う環境変数だけが渡ること。docker の代わりに、引数を出すだけのものを使う
mkdir "$work/bin"
printf '#!/bin/sh\n[ "$1" = run ] && echo "$@"\nexit 0\n' >"$work/bin/docker"
chmod +x "$work/bin/docker"
passed() { # 引数: ファイル オプション…
  PATH="$work/bin:$PATH" PGHOST=a PGPASSWORD=himitsu MYSQL_HOST=b MYSQL_PWD=himitsu ./kasasagi "$@"
}
printf '{\n  "database": "mysql"\n}\n' >"$work/m.kasasagi.json"
out=$(passed "$work/m.kasasagi.json")
case "$out" in *PGHOST* | *PGPASSWORD* | *himitsu*) fail "MySQL のモデルに、余計な環境変数を渡している" ;; esac
case "$out" in *"--env MYSQL_HOST --env MYSQL_PWD"*) ;; *) fail "MySQL の環境変数を渡していない" ;; esac
out=$(passed examples/shop.kasasagi.json)
case "$out" in *MYSQL_* | *himitsu*) fail "PostgreSQL のモデルに、余計な環境変数を渡している" ;; esac
for kind in sqlite bigquery; do
  out=$(passed "$work/new.kasasagi.json" --database "$kind")
  case "$out" in *PGHOST* | *MYSQL_* | *pgpass*) fail "$kind のモデルに、余計なものを渡している" ;; esac
done
for kind in mysql mariadb; do
  out=$(passed "$work/new.kasasagi.json" --database "$kind")
  case "$out" in *PGHOST*) fail "新しい $kind のモデルに、余計な環境変数を渡している" ;; esac
  case "$out" in *"--env MYSQL_HOST --env MYSQL_PWD"*) ;; *) fail "$kind の環境変数を渡していない" ;; esac
  case "$out" in *"--database $kind"*) ;; *) fail "DB の種類が伝わらない" ;; esac
done
echo "OK: DB の種類ごとの環境変数"
