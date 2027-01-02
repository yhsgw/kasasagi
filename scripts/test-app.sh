#!/usr/bin/env bash
# 実行用イメージと ./kasasagi を、利用者と同じようにホストから動かして確かめる。
set -euo pipefail
cd "$(dirname "$0")/.."
# 期待値は日本語。ほかの言語は、確かめるところで選ぶ
export KASASAGI_LANG=ja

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
  local name=$1 port=$2 model base url token revision owner bound i
  shift 2
  mkdir "$work/$name"
  cp examples/shop.kasasagi.json "$work/$name/モデル 1.kasasagi.json"
  chmod 664 "$work/$name/モデル 1.kasasagi.json"
  # 後ろのコマンドがログを作る前に読んでも、失敗しないようにする
  : >"$work/log-$name"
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
  [ "$(status "$base/api/start")" = 403 ] || fail "$name: トークンなしで読めてしまう"
  [ "$(status -H "x-kasasagi-token: $token" -H 'Host: evil.example' "$base/api/start")" = 403 ] || fail "$name: 別の Host で読めてしまう"
  [ "$(status -H "x-kasasagi-token: $token" "$base/api/start")" = 200 ] || fail "$name: 開くモデルが分からない"
  model=$base/api/models/$(sed -n 's/.*"open":"\([^"]*\)".*/\1/p' "$work/body")/model
  [ "$(status "$model")" = 403 ] || fail "$name: トークンなしで読めてしまう"
  [ "$(status -H "x-kasasagi-token: $token" "$model")" = 200 ] || fail "$name: モデルを読めない"

  # 図の位置だけを変えて保存し、ファイルに反映されることと、所有者を確かめる
  revision=$(sed -n 's/.*"revision":"\([0-9a-f]*\)".*/\1/p' "$work/body")
  sed -n 's/.*"model":\(.*\)}$/\1/p' "$work/body" | sed 's/"x":420/"x":421/' >"$work/model"
  printf '{"baseRevision":"%s","model":%s}' "$revision" "$(cat "$work/model")" >"$work/request"
  [ "$(status -X PUT -H "x-kasasagi-token: $token" -H "Origin: $base" --data-binary "@$work/request" "$model")" = 200 ] || fail "$name: 保存できない"
  [ "$(diff examples/shop.kasasagi.json "$work/$name/モデル 1.kasasagi.json" | grep -c '^>')" = 1 ] || fail "$name: 変わった行が 1 行でない"
  [ -O "$work/$name/モデル 1.kasasagi.json" ] || fail "$name: ファイルの所有者が実行した人でない"
  [ "$(ls -l "$work/$name/モデル 1.kasasagi.json" | cut -c1-10)" = -rw-rw-r-- ] || fail "$name: 保存すると、ファイルの権限が変わる"
  [ "$(ls -A "$work/$name" | wc -l | tr -d ' ')" = 1 ] || fail "$name: 余計なファイルが残っている"

  # CA 証明書のファイルが、コンテナの中から読めること。読めないと、つなぐ前に別のエラーになる
  if [ -n "${PGSSLROOTCERT:-}" ]; then
    printf '%s' '{"database":"postgresql","name":"x","schema":"public","connection":{"host":"127.0.0.1","port":"9","database":"x","user":"x","password":"","tls":"verify"}}' >"$work/request"
    [ "$(status -X POST -H "x-kasasagi-token: $token" -H "Origin: $base" --data-binary "@$work/request" "$base/api/import")" = 502 ] || fail "$name: 取り込みの応答が違う"
    grep -qE '"source\.(refused|localFromContainer)"' "$work/body" || fail "$name: CA 証明書を読めない"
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

# 初めて作るときや、版や依存を変えたあとは、時間がかかる。URL を待つ時間に含めないよう、先に作っておく
docker build --quiet --target app --tag kasasagi:local --file docker/Dockerfile . >/dev/null || fail "イメージを作れない"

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
# system は、ファイルの場所ではなく決まった値なので、同じ名前のファイルがあっても、値のまま渡す
echo '-----BEGIN CERTIFICATE-----' >"$work/system"
printf '#!/bin/sh\n[ "$1" = run ] && echo "$@" "値=$PGSSLROOTCERT"\nexit 0\n' >"$work/bin/docker"
root=$PWD
for command in "$root/examples/shop.kasasagi.json" "compare $root/examples/shop.kasasagi.json --db" "alter $root/examples/shop.kasasagi.json --db"; do
  # shellcheck disable=SC2086
  out=$(cd "$work" && PATH="$work/bin:$PATH" PGSSLROOTCERT=system "$root/kasasagi" $command)
  case "$out" in *"--env PGSSLROOTCERT "*"値=system") ;; *) fail "system を、値のまま渡していない: $command" ;; esac
  case "$out" in *PGSSLROOTCERT.pem* | *"$work/system"*) fail "system を、ファイルとして渡している: $command" ;; esac
done
printf '#!/bin/sh\n[ "$1" = run ] && echo "$@"\nexit 0\n' >"$work/bin/docker"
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

# ここから、check、ddl、compare、alter、format、show、import、guide のコマンド
expect_code() { # 引数: 終了コード 引数…。出力は $work/out と $work/err に残す
  local expected=$1 actual=0
  shift
  ./kasasagi "$@" >"$work/out" 2>"$work/err" || actual=$?
  [ "$actual" = "$expected" ] || { cp "$work/out" "$work/log-out"; cp "$work/err" "$work/log-err"; fail "終了コードが $expected でなく $actual: $*"; }
}

# 起動の失敗は、「違いがある」の 1 と紛れないように 2 にする
expect_code 2 examples/shop.kasasagi.json --port
expect_code 2 examples/shop.kasasagi.json --database
expect_code 2
failing_docker() { # 引数: build の終了コード run の終了コード
  mkdir -p "$work/failing"
  printf '#!/bin/sh\ncase "$1" in build) exit %s ;; run) exit %s ;; *) exit 1 ;; esac\n' "$1" "$2" >"$work/failing/docker"
  chmod +x "$work/failing/docker"
}
with_failing_docker() { (PATH="$work/failing:$PATH"; expect_code "$@") || exit 1; }
failing_docker 1 0
with_failing_docker 2 examples/shop.kasasagi.json
with_failing_docker 2 check examples/shop.kasasagi.json
for code in 125 126 127 137; do
  failing_docker 0 "$code"
  with_failing_docker 2 check examples/shop.kasasagi.json
done
for code in 0 1 2 3; do
  failing_docker 0 "$code"
  with_failing_docker "$code" check examples/shop.kasasagi.json
done
echo "OK: 起動できないときの終了コード"

# パスワードを引数で渡されたら断り、値はどこにも出さない
for given in --password=himitsu -phimitsu --pass=himitsu postgres://u:himitsu@h/d --unknown=himitsu -xhimitsu; do
  for command in "compare examples/shop.kasasagi.json --db" examples/shop.kasasagi.json; do
    # shellcheck disable=SC2086
    expect_code 2 $command "$given"
    grep -q himitsu "$work/out" "$work/err" && fail "断る文に値が出る: $given"
  done
done
expect_code 2 compare examples/shop.kasasagi.json --db --password himitsu
grep -q himitsu "$work/out" "$work/err" && fail "断る文に値が出る"

# docker に渡す引数。接続しないコマンドは、ネットワークも接続情報も使わない
cp examples/shop.kasasagi.json "$work/a.kasasagi.json"
for command in "check $work/a.kasasagi.json" "ddl $work/a.kasasagi.json" "format $work/a.kasasagi.json --check" "format --check $work/a.kasasagi.json" "show $work/a.kasasagi.json" "show $work/a.kasasagi.json --table orders --around 1 --format json" "compare $work/a.kasasagi.json --with $work/a.kasasagi.json"; do
  # shellcheck disable=SC2086
  out=$(passed $command)
  case "$out" in *"--network none"*) ;; *) fail "ネットワークにつながる: $command" ;; esac
  # 環境変数は、端末に出す言語の 1 つだけ
  case "$out" in *"--env KASASAGI_LANG=ja "*) ;; *) fail "言語を渡していない: $command" ;; esac
  case "${out/--env KASASAGI_LANG=ja /}" in *--env* | *pgpass* | *himitsu* | *--publish*) fail "余計なものを渡している: $command" ;; esac
  case "$out" in *"target=/model/a.kasasagi.json\",readonly"*) ;; *) fail "モデルが読み取り専用でない: $command" ;; esac
  # 書き込める場所を渡さない
  [ "$(echo "$out" | grep -o 'type=bind' | wc -l)" -eq "$(echo "$out" | grep -o ',readonly' | wc -l)" ] || fail "書き込める場所を渡している: $command"
done
out=$(passed compare "$work/a.kasasagi.json" --db)
case "$out" in *himitsu* | *MYSQL_*) fail "docker の引数に、余計なものが出る" ;; esac
case "$out" in *"--env PGHOST --env PGPASSWORD"*) ;; *) fail "PostgreSQL の環境変数を渡していない" ;; esac
case "$out" in *"--network none"* | *--publish* | *--tty*) fail "DB と比べるときの起動のしかたが違う" ;; esac
out=$(passed compare "$work/m.kasasagi.json" --db --schema x)
case "$out" in *"--env MYSQL_HOST --env MYSQL_PWD"*) ;; *) fail "MySQL の環境変数を渡していない" ;; esac
case "$out" in *PGHOST* | *himitsu*) fail "MySQL のモデルに、余計なものを渡している" ;; esac
out=$(passed alter "$work/a.kasasagi.json" --db --no-transaction)
case "$out" in *"--env PGHOST --env PGPASSWORD"*) ;; *) fail "alter に、PostgreSQL の環境変数を渡していない" ;; esac
case "$out" in *himitsu* | *--publish* | *"--network none"*) fail "alter の起動のしかたが違う" ;; esac
case "$out" in *"alter /model/a.kasasagi.json --db --no-transaction"*) ;; *) fail "alter の指定を渡していない" ;; esac
[ "$(echo "$out" | grep -o 'type=bind' | wc -l)" -eq "$(echo "$out" | grep -o ',readonly' | wc -l)" ] || fail "alter に、書き込める場所を渡している"
# 書き換える format だけは、ファイルのあるフォルダを書けるようにする。リンクなら、先のファイルのフォルダだけ
mkdir "$work/real"
cp "$work/a.kasasagi.json" "$work/real/b.kasasagi.json"
ln -s real/b.kasasagi.json "$work/link.kasasagi.json"
ln -s schema.sql "$work/other.kasasagi.json"
for given in "a.kasasagi.json $work a.kasasagi.json" "link.kasasagi.json $work/real b.kasasagi.json"; do
  read -r name folder target <<<"$given"
  out=$(passed format "$work/$name")
  case "$out" in *"--network none"*) ;; *) fail "format が、ネットワークにつながる" ;; esac
  case "${out/--env KASASAGI_LANG=ja /}" in *--env* | *pgpass* | *himitsu* | *--publish*) fail "format に、余計なものを渡している" ;; esac
  [ "$(echo "$out" | grep -o 'type=bind' | wc -l)" -eq 1 ] || fail "format に、余計な場所を渡している"
  folder=$(cd -P "$folder" && pwd)
  case "$out" in *"\"source=$folder\",\"target=/model\" "*"format /model/$target"*) ;; *) fail "format に渡す場所が違う: $name" ;; esac
done
out=$(passed format "$work/link.kasasagi.json" --check)
case "$out" in *'target=/model/link.kasasagi.json",readonly'*) ;; *) fail "format --check のモデルが、読み取り専用でない" ;; esac
# 作る import は、置くフォルダだけを書けるようにする。読むファイルは、読み取り専用で渡す
folder=$(cd -P "$work/real" && pwd)
out=$(passed import "$work/real/new.kasasagi.json" --database sqlite --from "$work/schema.sql")
case "$out" in *"--network none"*) ;; *) fail "import --from が、ネットワークにつながる" ;; esac
case "${out/--env KASASAGI_LANG=ja /}" in *--env* | *pgpass* | *himitsu* | *--publish*) fail "import --from に、余計なものを渡している" ;; esac
case "$out" in *"\"source=$folder\",\"target=/model\" "*) ;; *) fail "import に渡す場所が違う" ;; esac
case "$out" in *'target=/from/schema.sql",readonly'*) ;; *) fail "import で読むファイルが、読み取り専用でない" ;; esac
[ "$(echo "$out" | grep -o 'type=bind' | wc -l)" -eq 2 ] || fail "import に、余計な場所を渡している"
case "$out" in *"import /model/new.kasasagi.json --database=sqlite --from=/from/schema.sql"*) ;; *) fail "import の指定を渡していない" ;; esac
out=$(passed import "$work/real/new.kasasagi.json" --database postgresql --db --schema x)
case "$out" in *"--env PGHOST --env PGPASSWORD"*) ;; *) fail "import に、PostgreSQL の環境変数を渡していない" ;; esac
case "$out" in *MYSQL_* | *himitsu* | *--publish* | *"--network none"*) fail "import --db の起動のしかたが違う" ;; esac
out=$(passed import "$work/real/new.kasasagi.json" --database mariadb --db)
case "$out" in *"--env MYSQL_HOST --env MYSQL_PWD"*) ;; *) fail "import に、MariaDB の環境変数を渡していない" ;; esac
case "$out" in *PGHOST* | *himitsu*) fail "MariaDB の import に、余計なものを渡している" ;; esac
# 手引きには、モデルもフォルダも接続情報も渡さない
out=$(passed guide)
case "$out" in *"--network none"*"kasasagi-cli:local guide") ;; *) fail "guide の起動のしかたが違う" ;; esac
case "${out/--env KASASAGI_LANG=ja /}" in *type=bind* | *--env* | *pgpass* | *himitsu* | *--publish*) fail "guide に、余計なものを渡している" ;; esac
# 空白、引用符、$ を含む名前も、1 つの引数のまま渡る
printf '#!/bin/sh\n[ "$1" = run ] && printf "%%s\\n" "$@"\nexit 0\n' >"$work/bin/docker"
out=$(passed alter "$work/a.kasasagi.json" --db --format json \
  --include 'column:t."it'\''s $HOME"' --include 'table:"a\u003a//b"' --rename '"-a"="b c"')
for given in "--include=column:t.\"it's \$HOME\"" '--include=table:"a\u003a//b"' '--rename="-a"="b c"' --format=json; do
  printf '%s\n' "$out" | grep -qxF -- "$given" || fail "alter に渡らない指定: $given"
done
out=$(passed show "$work/a.kasasagi.json" --table "it's \$HOME" --table -a --around -1)
for given in "--table=it's \$HOME" --table=-a --around=-1; do
  printf '%s\n' "$out" | grep -qxF -- "$given" || fail "show に渡らない指定: $given"
done
printf '#!/bin/sh\n[ "$1" = run ] && echo "$@"\nexit 0\n' >"$work/bin/docker"
# そのコマンドにない指定は、起動する前に断る
for command in "alter $work/a.kasasagi.json --db --accept x" "alter $work/a.kasasagi.json --with $work/a.kasasagi.json" \
  "compare $work/a.kasasagi.json --db --include x" "ddl $work/a.kasasagi.json --include x" \
  "format $work/a.kasasagi.json --db" "format $work/a.kasasagi.json --local-db" "format $work/a.kasasagi.json --output $work/x" \
  "show $work/a.kasasagi.json --db" "show $work/a.kasasagi.json --local-db" "show $work/a.kasasagi.json --output $work/x" "show $work/a.kasasagi.json --check" \
  "import $work/new.kasasagi.json --database sqlite --from $work/none.sql" "import $work/none/new.kasasagi.json --database postgresql --db" \
  "import $work/new.kasasagi.json --database bigquery --from $work/schema.sql --from $work/schema.sql" "import $work/new.kasasagi.json --database sqlite --output $work/x" \
  "import $work/new.json --database postgresql --db" "import /new.kasasagi.json --database postgresql --db" "check $work/a.kasasagi.json --from $work/schema.sql" "compare $work/a.kasasagi.json --db --database mysql" \
  "check $work/a.kasasagi.json --table x" "compare $work/a.kasasagi.json --db --around 1" \
  "guide $work/a.kasasagi.json" "guide --output $work/x" "guide --db" \
  "check $work/a.kasasagi.json --check" "format $work/other.kasasagi.json" "format $work/none.kasasagi.json" \
  "check $work/a.kasasagi.json --db" "ddl $work/a.kasasagi.json --db" "compare $work/a.kasasagi.json --db --output $work/x"; do
  # shellcheck disable=SC2086
  expect_code 2 $command
done
echo "OK: コマンドで docker に渡すもの"

# 本物のコンテナで動かす。パスには、空白や , を含める
mkdir "$work/設計, 1"
model="$work/設計, 1/shop.kasasagi.json"
cp examples/shop.kasasagi.json "$model"
expect_code 0 check "$model"
expect_code 0 ddl "$model"
[ ! -s "$work/err" ] || fail "成功したのに、標準エラーに何かが出る"
expect_code 0 ddl "$model" --output "$work/設計, 1/shop.sql"
cmp "$work/設計, 1/shop.sql" "$work/out" 2>/dev/null && fail "ファイルに書いたのに、標準出力にも出る"
grep -q 'CREATE TABLE' "$work/設計, 1/shop.sql" || fail "DDL を書けない"
[ -O "$work/設計, 1/shop.sql" ] || fail "書いたファイルの所有者が実行した人でない"
expect_code 0 compare "$model" --with "$model"
sed 's/"name": "orders"/"name": "orders_2"/; s/"table": "orders"/"table": "orders_2"/; s/^    "orders": {/    "orders_2": {/' "$model" >"$work/b.kasasagi.json"
expect_code 1 compare "$model" --with "$work/b.kasasagi.json"
grep -q 'table:orders_2' "$work/out" || fail "違いが出ない"
[ ! -s "$work/err" ] || fail "結果の一部が標準エラーに出る"
expect_code 1 compare "$model" --with "$work/b.kasasagi.json" --accept table:orders_2
[ -O "$work/設計, 1/shop.kasasagi-reviewed.json" ] || fail "確認済みの記録を書けない"
expect_code 1 compare "$model" --with "$work/b.kasasagi.json"
grep -q '確認済みの 1 件' "$work/out" || fail "確認済みの記録を読まない"
cmp -s examples/shop.kasasagi.json "$model" || fail "モデルが書き換わっている"

# 一部だけを読む。知らせのほかの行は、ファイルにそのままある
expect_code 0 show "$model"
grep -qxF '  "orders" "注文" 4' "$work/out" || fail "一覧が出ない"
expect_code 0 show "$model" --table orders --around 1
[ ! -s "$work/err" ] || fail "成功したのに、標準エラーに何かが出る"
[ "$(grep -c '^ ' "$work/out")" -gt 20 ] || fail "中身が出ない"
grep '^ ' "$work/out" | grep -vxFf "$model" && fail "ファイルと違う行が出る"
expect_code 2 show "$model" --table order
grep -q '近い名前: "orders"' "$work/err" || fail "近い名前が出ない"
expect_code 2 show "$model" --table orders --around -1
grep -q '0 以上の整数' "$work/err" || fail "--around の値を断らない"
cmp -s examples/shop.kasasagi.json "$model" || fail "モデルが書き換わっている"

# 手引きは、文書のファイルから、ほかの言語への案内の行と次の空行を除いたもの
for given in "ja docs/agent-guide.md" "en docs/en/agent-guide.md"; do
  read -r name file <<<"$given"
  expect_code 0 guide --lang "$name"
  [ ! -s "$work/err" ] || fail "成功したのに、標準エラーに何かが出る"
  sed '3,4d' "$file" | cmp -s - "$work/out" || fail "手引きが、文書と違う: $name"
done

# 整える。書き換えるのは、そのファイルだけ
tr -d '\n' <examples/shop.kasasagi.json >"$model"
chmod 640 "$model"
cp "$model" "$work/before"
before=$(ls -A "$work/設計, 1")
expect_code 1 format "$model" --check
cmp -s "$work/before" "$model" || fail "--check なのに書き換わっている"
ln -s "設計, 1/shop.kasasagi.json" "$work/to-model.kasasagi.json"
expect_code 0 format "$work/to-model.kasasagi.json"
cmp -s examples/shop.kasasagi.json "$model" || fail "画面の保存と同じ形にならない"
[ -L "$work/to-model.kasasagi.json" ] || fail "リンクが、普通のファイルになっている"
[ -O "$model" ] && [ "$(ls -l "$model" | cut -c1-10)" = -rw-r----- ] || fail "整えると、所有者か権限が変わる"
[ "$(ls -A "$work/設計, 1")" = "$before" ] || fail "整えたあとに、余計なファイルが残っている"
expect_code 0 format "$model" --check
sed 's/"tables": \[/"tables": [], "tables": [/' "$work/before" >"$model"
cp "$model" "$work/before"
expect_code 2 format "$model"
cmp -s "$work/before" "$model" || fail "整えられないのに書き換わっている"
cp examples/shop.kasasagi.json "$model"

# SQLite の取り込みは、権限を絞った別のプロセスで動く。ネットワークのないコンテナの中でも動くこと
printf '{\n  "format": "kasasagi",\n  "formatVersion": 2,\n  "name": "x",\n  "database": "sqlite",\n  "tables": [{ "name": "a", "columns": [{ "name": "id", "type": "INTEGER" }] }],\n  "relations": []\n}\n' >"$work/lite.kasasagi.json"
printf 'CREATE TABLE a (id INTEGER CHECK (id > 0));' >"$work/schema.sql"
expect_code 3 compare "$work/lite.kasasagi.json" --with "$work/schema.sql"
expect_code 2 compare "$work/lite.kasasagi.json" --with "$work/ない.sql"

# 新しいモデルを作る。持ち主は実行した人で、ほかには何も残さない
mkdir "$work/新しい, 1"
expect_code 3 import "$work/新しい, 1/new.kasasagi.json" --database sqlite --from "$work/schema.sql"
grep -q 'CHECK 制約' "$work/out" || fail "図にできないものを知らせない"
record="$work/新しい, 1/new.kasasagi-not-imported.json"
[ "$(ls -A "$work/新しい, 1" | wc -l)" -eq 2 ] && [ -O "$record" ] || fail "作ったあとに、記録がないか、余計なファイルが残っている"
expect_code 0 ddl "$work/新しい, 1/new.kasasagi.json"
grep -q 'NOT INCLUDED: 1 definition' "$work/out" || fail "ddl が、隣の記録を読んでいない"
expect_code 0 check "$work/新しい, 1/new.kasasagi.json"
grep -q '取り込めなかった定義が 1 件あります(new.kasasagi-not-imported.json)' "$work/out" || fail "check が、隣の記録を読んでいない"
echo '{' >"$record"
expect_code 2 ddl "$work/新しい, 1/new.kasasagi.json"
[ ! -s "$work/out" ] || fail "記録を読めないのに、DDL を出している"
[ -O "$work/新しい, 1/new.kasasagi.json" ] || fail "作ったファイルの所有者が実行した人でない"
expect_code 0 format "$work/新しい, 1/new.kasasagi.json" --check
cp "$work/新しい, 1/new.kasasagi.json" "$work/before"
expect_code 2 import "$work/新しい, 1/new.kasasagi.json" --database sqlite --from "$work/schema.sql"
cmp -s "$work/before" "$work/新しい, 1/new.kasasagi.json" || fail "今あるファイルを書き換えている"
ln -s none "$work/新しい, 1/link.kasasagi.json"
expect_code 2 import "$work/新しい, 1/link.kasasagi.json" --database sqlite --from "$work/schema.sql"
[ -L "$work/新しい, 1/link.kasasagi.json" ] && [ ! -e "$work/新しい, 1/none" ] || fail "先のないリンクに書いている"
PGHOST=127.0.0.1 PGPORT=9 PGUSER=dare PGPASSWORD=himitsu expect_code 2 import "$work/新しい, 1/db.kasasagi.json" --database postgresql --db
[ ! -s "$work/out" ] && [ ! -e "$work/新しい, 1/db.kasasagi.json" ] || fail "失敗したのに、何かが出るか、ファイルができている"
grep -Eq 'himitsu|dare|127\.0\.0\.1' "$work/err" && fail "失敗の理由に、接続先か認証情報が出る"

# つながらない DB。接続先と認証情報を、出力に出さない
PGHOST=127.0.0.1 PGPORT=9 PGUSER=dare PGPASSWORD=himitsu expect_code 2 compare "$model" --db
[ ! -s "$work/out" ] || fail "失敗したのに、標準出力に何かが出る"
PGHOST=127.0.0.1 PGPORT=9 PGUSER=dare PGPASSWORD=himitsu expect_code 2 alter "$model" --db --output "$work/設計, 1/change.sql"
[ ! -e "$work/設計, 1/change.sql" ] || fail "失敗したのに、SQL を書いている"
expect_code 2 alter "$work/lite.kasasagi.json" --db
grep -q 'PostgreSQL のモデルだけ' "$work/err" || fail "対象でない理由が出ない"
PGHOST=127.0.0.1 PGPORT=9 PGUSER=dare PGPASSWORD=himitsu expect_code 2 compare "$model" --db
grep -Eq 'himitsu|dare|127\.0\.0\.1' "$work/err" && fail "失敗の理由に、接続先か認証情報が出る"
grep -q '接続を断られました' "$work/err" || fail "つながらない理由が出ない"
echo "OK: コマンドの実行"
