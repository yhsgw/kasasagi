#!/usr/bin/env bash
# docs/ci.md の例から、DB の設定とコマンドを取り出して、書いてあるとおりに動かす。
# docs/safe-changes.md の「基本の流れ」も、同じ DB で動かす。ほかの SQL は test/db/safe-changes.test.ts で動かす。
# CI のランナーの代わりに、使い捨ての DB を 127.0.0.1 の空いているポートで起動する。
# npm のパッケージは、npm から取らずに、このソースから作ったものに置き換える。
# macOS 標準の bash 3.2 でも動く書き方にしている。
set -euo pipefail
cd "$(dirname "$0")/.."
# 期待値は日本語。ほかの言語は、確かめるところで選ぶ
export KASASAGI_LANG=ja
root=$PWD
guide=$root/docs/ci.md

work=$(mktemp -d)
log=$work # 並行して動かす組ごとに分ける
containers=
cleanup() {
  # shellcheck disable=SC2086
  [ -z "$containers" ] || docker rm --force --volumes $containers >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
fail() {
  echo "失敗: $1" >&2
  cat "$log/out" "$log/err" >&2 2>/dev/null || true
  exit 1
}

# --- 文書から取り出す ---

block() { # 引数: 見出し 何番めのコードか [文書]
  awk -v title="$1" -v n="$2" '
    /^ *```/ { if (code) code = 0; else { code = 1; if (inside) count++ } next }
    code { if (inside && count == n) print; next }
    /^#+ / { line = $0; sub(/^#+ /, "", line); inside = (line == title) }
  ' "${3:-$guide}"
}
save_block() { # 引数: 見出し 何番めのコードか ファイル [文書]
  block "$1" "$2" "${4:-$guide}" >"$work/$3"
  [ -s "$work/$3" ] || fail "${4:-$guide} の「$1」に、$2 番めのコードがない"
}
# ここから下は、YAML のうち、手引きの例で使う書き方だけを読む
under() { # 引数: ファイル 項目の行(字下げを含む)。その下の、字下げの深い行を、字下げを除いて出す
  awk -v key="$2" '
    function depth(s) { match(s, /^ */); return RLENGTH }
    found && NF && depth($0) <= depth(key) { exit }
    found { if (!cut && NF) cut = depth($0); print substr($0, cut + 1) }
    $0 == key { found = 1 }
  ' "$1"
}
step() { # 引数: ファイル ステップの名前。run の中身を出す
  under "$1" "      - name: $2" >"$log/step"
  if grep -q '^run: |$' "$log/step"; then under "$log/step" 'run: |'; else sed -n 's/^run: //p' "$log/step"; fi
}
variables() { # 引数: ファイル 項目の行。名前=値 の形で出す
  under "$1" "$2" | sed -n 's/^\([A-Z_]*\): *"\{0,1\}\([^"]*\)"\{0,1\}$/\1=\2/p'
}

save_block "GitHub Actions の例" 1 postgresql.yml
save_block "MySQL、MariaDB" 1 mysql.yml
save_block "MySQL、MariaDB" 2 mariadb.yml
save_block "SQLite" 1 sqlite.yml
save_block "コンテナで動かす" 1 container.yml
save_block "結果の扱い" 1 allow-review.sh
save_block "要確認が出たとき" 1 accept-view.sh
save_block "移行のツールが作るテーブル" 1 accept-table.sh
save_block "名前を変えたとき" 1 rename.sh
save_block "基本の流れ" 1 basic.sh "$root/docs/safe-changes.md"

# --- 安全のための設定が、例から抜けていないこと ---

example=$work/postgresql.yml
uses=$(grep -c 'uses:' "$example")
[ "$uses" -gt 0 ] || fail "アクションがない"
[ "$(grep -Ec 'uses: [a-z/-]+@[0-9a-f]{40} # v[0-9.]+$' "$example")" = "$uses" ] || fail "ハッシュで固定していないアクションがある"
[ "$(grep -c '^ *persist-credentials: false$' "$example")" = "$(grep -c 'uses: actions/checkout@' "$example")" ] || fail "persist-credentials: false のない checkout がある"
[ "$(under "$example" 'permissions:')" = "contents: read" ] || fail "permissions が contents: read だけでない"
for file in postgresql mysql; do
  variables "$work/$file.yml" '    env:' | grep -qx KASASAGI_LANG=ja || fail "例に、言語の指定がない: $file"
done
container=$work/container.yml
grep -q '^ *KASASAGI_COMMIT: <固定するコミット>$' "$container" || fail "kasasagi のコミットを固定する行がない"
version=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' package.json)
# 今の版に固定した呼び方だけを使っていること。ワークフローの中では、入れてよいかを聞かせない
grep -h 'npx' "$work"/*.yml | grep -vF "npx --yes kasasagi@$version " && fail "例に、版を固定していない npx がある"
grep -ho 'kasasagi@[^ `]*' "$guide" | grep -vxF -e "kasasagi@$version" -e kasasagi@latest && fail "手引きに、今の版と違う番号がある"
grep -Eq 'pull_request_target|secrets\.|continue-on-error|--accept' "$work"/*.yml && fail "例に、使ってはいけないものがある"
echo "OK: 手引きの例の設定"

if [ "$(uname -s)" != Linux ]; then
  echo "DB につなぐために、コンテナにホストのネットワークを使わせるので、Linux だけで動かす"
  exit 0
fi

# --- ランナーの代わり ---

# 実行する人の環境変数に左右されないようにする
unset PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD PGSSLMODE PGSSLROOTCERT
unset MYSQL_HOST MYSQL_TCP_PORT MYSQL_DATABASE MYSQL_USER MYSQL_PWD MYSQL_SSL_CA
export PGPASSFILE=$work/none RUNNER_TEMP=$work/temp

# 例のイメージの名前を、テストで使っているダイジェスト付きのものに置き換える
pinned() { # 引数: 名前:版
  local found
  found=$(sed -n "s#^ *image: \(\(docker.io/\)\{0,1\}\(library/\)\{0,1\}${1}\.[^ ]*@sha256:[0-9a-f]*\)\$#\1#p" compose.yaml | head -n 1)
  [ -n "$found" ] || fail "テストしていない版のイメージ: $1"
  echo "$found"
}
image_of() { sed -n 's/^ *image: //p' "$1"; }

mkdir "$work/bin" "$work/temp"
client() { # 引数: コマンド イメージ。ランナーにあるコマンドがなければ、イメージの中のもので代える
  command -v "$1" >/dev/null && return
  cat >"$work/bin/$1" <<TEXT
#!/bin/sh
exec docker run --rm --interactive --network host --user "\$(id -u):\$(id -g)" \\
  --env PGHOST --env PGPORT --env PGDATABASE --env PGUSER --env PGOPTIONS --env MYSQL_HOST --env MYSQL_TCP_PORT \\
  --mount "type=bind,source=\$PWD,target=/repo,readonly" --workdir /repo --entrypoint $1 $2 "\$@"
TEXT
  chmod +x "$work/bin/$1"
}
client psql "$(pinned "$(image_of "$work/postgresql.yml")")"
client mysql "$(pinned "$(image_of "$work/mysql.yml")")"
# サーバーより古い pg_dump は使えないので、いつもイメージの中のものを使う。写しを書けるように、フォルダを書ける形で渡す
cat >"$work/bin/pg_dump" <<TEXT
#!/bin/sh
exec docker run --rm --network host --user "\$(id -u):\$(id -g)" \\
  --env PGHOST --env PGPORT --env PGDATABASE --env PGUSER \\
  --mount "type=bind,source=\$PWD,target=/repo" --workdir /repo --entrypoint pg_dump $(pinned "$(image_of "$work/postgresql.yml")") "\$@"
TEXT
chmod +x "$work/bin/pg_dump"
if ! command -v sqlite3 >/dev/null; then
  cat >"$work/bin/sqlite3" <<'TEXT'
#!/bin/sh
[ "$1" = -bail ] || exit 9
exec docker run --rm --interactive --network none --user "$(id -u):$(id -g)" \
  --mount "type=bind,source=$(dirname "$2"),target=/data" --entrypoint node kasasagi-cli:local -e '
  const { DatabaseSync } = require("node:sqlite");
  new DatabaseSync("/data/" + process.argv[1]).exec(require("node:fs").readFileSync(0, "utf8"));' "$(basename "$2")"
TEXT
  chmod +x "$work/bin/sqlite3"
fi

# npx の代わり。名前と版を確かめてから、作ったパッケージを、手引きと同じように npx で動かす
mkdir "$work/package"
docker run --rm --init --pull never --network none --user "$(id -u):$(id -g)" --cpus 1 --memory 2g \
  --volume "$root:/work/app:ro" --volume "$work/package:/out" \
  kasasagi-dev:local node scripts/build-package.ts /out >"$work/out" 2>&1 || fail "パッケージを作れない"
cat >"$work/bin/npx" <<TEXT
#!/bin/sh
[ "\$1" = --yes ] && shift
[ "\$1" = kasasagi@$version ] || { echo "npx に渡したものが違う: \$1" >&2; exit 9; }
shift
exec docker run --rm --init --pull never --network host --user "\$(id -u):\$(id -g)" --env NO_COLOR=1 --env KASASAGI_LANG \\
  --env PGHOST --env PGPORT --env PGDATABASE --env PGUSER --env MYSQL_HOST --env MYSQL_TCP_PORT --env MYSQL_DATABASE --env MYSQL_USER \\
  --mount "type=bind,source=$work,target=$work" --workdir "\$PWD" \\
  kasasagi-dev:local npx --yes --offline --package="$work/package/kasasagi-$version.tgz" -- kasasagi "\$@"
TEXT
printf '#!/bin/sh\nexec npx --yes kasasagi@%s "$@"\n' "$version" >"$work/bin/kasasagi"
chmod +x "$work/bin/npx" "$work/bin/kasasagi"
export PATH="$work/bin:$PATH"

start_db() { # 引数: 例のファイル ポート データの場所。コンテナの ID を出す
  local args line options
  args=(--detach --publish "127.0.0.1::$2" --tmpfs "$3" --memory 768m --security-opt no-new-privileges)
  while read -r line; do args+=(--env "$line"); done < <(variables "$1" '        env:')
  options=$(under "$1" '        options: >-' | tr '\n' ' ')
  eval "args+=($options)"
  docker run "${args[@]}" "$(pinned "$(image_of "$1")")"
}
wait_db() { # 引数: コンテナ
  local i state
  for i in $(seq 1 480); do
    state=$(docker inspect --format '{{.State.Health.Status}}' "$1") || break
    [ "$state" = healthy ] && return
    sleep 0.25
  done
  docker logs "$1" >"$log/out" 2>&1 || true
  fail "DB が起動しない"
}
port_of() { docker port "$1" "$2/tcp" | sed -n 's/^127.0.0.1://p'; }

# 例のリポジトリ
repo() { # 引数: 名前
  log=$work/log-$1
  mkdir -p "$log" "$work/$1/db/migrations"
  ln -s "$root" "$work/$1/.kasasagi"
  cd "$work/$1"
}
expect_script() { # 引数: 終了コード(「0 以外」は failed) スクリプトのファイル
  local actual=0
  # run: と同じように動かす
  bash -e "$2" >"$log/out" 2>"$log/err" || actual=$?
  if [ "$1" = failed ]; then
    [ "$actual" != 0 ] || fail "失敗しない: $(cat "$2")"
  else
    [ "$actual" = "$1" ] || fail "終了コードが $1 でなく $actual: $(cat "$2")"
  fi
}
expect_step() { # 引数: 終了コード 例のファイル ステップの名前
  step "$2" "$3" >"$log/run.sh"
  [ -s "$log/run.sh" ] || fail "ステップがない: $3"
  expect_script "$1" "$log/run.sh"
}
check_step="設計を検査する" migrate_step="移行の SQL を流す" compare_step="モデルと比べる"
[ "$(step "$container" "$migrate_step")" = "$(step "$example" "$migrate_step")" ] || fail "コンテナの例で、移行の SQL の流し方が違う"

# kasasagi を取り出すステップ。取り出し元を、小さなリポジトリに置き換える。最新ではなく、指定したコミットになること
mkdir "$work/fetch"
origin() { git -C "$work/origin" -c user.name=x -c user.email=x@example.com -c commit.gpgsign=false "$@"; }
git init --quiet "$work/origin"
echo 1 >"$work/origin/version" && origin add version && origin commit --quiet --message 1
KASASAGI_COMMIT=$(origin rev-parse HEAD)
echo 2 >"$work/origin/version" && origin commit --quiet --all --message 2
export KASASAGI_COMMIT
(
  cd "$work/fetch"
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.file://$work/origin.insteadOf"
  export GIT_CONFIG_VALUE_0=https://github.com/yhsgw/kasasagi.git
  expect_step 0 "$container" "kasasagi を取り出す"
)
[ "$(cat "$work/fetch/.kasasagi/version")" = 1 ] || fail "指定したコミットを取り出さない"

# 要確認だけを通す例。1 と 2 は失敗のままにする。終了コードだけを返す、代わりのコマンドで確かめる
mkdir "$work/codes"
printf '#!/bin/sh\nexit "$CODE"\n' >"$work/codes/npx"
chmod +x "$work/codes/npx"
for pair in 0:0 1:1 2:2 3:0; do
  (PATH=$work/codes:$PATH CODE=${pair%:*} expect_script "${pair#*:}" "$work/allow-review.sh")
done

# 3 つの DB を同時に起動しておく
pg=$(start_db "$work/postgresql.yml" 5432 /var/lib/postgresql); containers="$pg"
my=$(start_db "$work/mysql.yml" 3306 /var/lib/mysql); containers="$containers $my"
maria=$(start_db "$work/mariadb.yml" 3306 /var/lib/mysql); containers="$containers $maria"

# --- PostgreSQL ---

# CI では、毎回空の DB から始まる
empty_db() {
  docker exec "$pg" psql --quiet --username postgres --dbname postgres \
    --command "DROP DATABASE $PGDATABASE" --command "CREATE DATABASE $PGDATABASE" >"$log/out" 2>&1 || fail "DB を空にできない"
}

test_postgresql() {
  repo postgresql
  wait_db "$pg"
  for line in $(variables "$example" '    env:'); do export "${line?}"; done
  PGPORT=$(port_of "$pg" 5432)
  export PGPORT
  cp "$root/examples/shop.kasasagi.json" db/myapp.kasasagi.json
  kasasagi ddl db/myapp.kasasagi.json --output db/migrations/0001_first.sql 2>/dev/null
  expect_step 0 "$example" "$check_step"
  expect_step 0 "$example" "$migrate_step"
  expect_step 0 "$example" "$compare_step"
  # コンテナで動かす手順でも、同じ結果になる
  expect_step 0 "$container" "$check_step"
  expect_step 0 "$container" "$compare_step"

  # 移行だけを変えると、ずれを見つける
  echo 'ALTER TABLE orders ADD COLUMN cancelled_at timestamptz;' >db/migrations/0002_cancel.sql
  empty_db
  expect_step 0 "$example" "$migrate_step"
  expect_step 1 "$example" "$compare_step"
  grep -q 'id=column:orders.cancelled_at' "$log/out" || fail "ずれが結果に出ない"
  cp "$log/out" "$log/package"
  expect_step 1 "$container" "$compare_step"
  cmp "$log/package" "$log/out" || fail "npm のパッケージとコンテナで、結果が違う"

  # 途中の移行が失敗したら、続きが通っても失敗にする
  echo 'ALTER TABLE nothing ADD COLUMN x integer;' >db/migrations/0002_cancel.sql
  echo 'SELECT 1;' >db/migrations/0003_last.sql
  empty_db
  expect_step failed "$example" "$migrate_step"
  rm db/migrations/0002_cancel.sql db/migrations/0003_last.sql

  # DB をモデルに合わせる、基本の流れ。流した変更の違いはなくなり、含めなかったものだけが残る
  echo 'DROP INDEX orders_customer_id_idx; ALTER TABLE orders ADD COLUMN cancelled_at timestamptz;' >db/migrations/0002_cancel.sql
  empty_db
  expect_step 0 "$example" "$migrate_step"
  expect_step 1 "$example" "$compare_step"
  cp db/myapp.kasasagi.json myapp.kasasagi.json
  # 手で 1 行ずつ流すときと同じように、3 で終わる alter の後も続ける
  sed 's/^kasasagi alter .*/& || [ $? = 3 ]/' "$work/basic.sh" >"$log/run.sh"
  expect_script 1 "$log/run.sh"
  [ -s before.dump ] || fail "写しがない"
  grep -q '^CREATE INDEX orders_customer_id_idx ON public.orders' change.sql || fail "足す SQL がない"
  grep -q '違い 1 件' "$log/out" || fail "流したあとの違いが 1 件でない"
  grep -q 'id=column:orders.cancelled_at' "$log/out" || fail "含めなかった違いが残らない"
  rm db/migrations/0002_cancel.sql

  # つながらないときは 2。違いがないことにはしない
  PGPORT=9 expect_step 2 "$example" "$compare_step"

  # 改名の指定。名前の違いは残るので、1 のまま
  cat >db/myapp.kasasagi.json <<'TEXT'
{
  "format": "kasasagi",
  "formatVersion": 1,
  "name": "myapp",
  "database": "postgresql",
  "schema": "public",
  "tables": [{ "name": "customers", "columns": [{ "name": "id", "type": "integer", "notNull": true }, { "name": "tel", "type": "text" }], "primaryKey": { "columns": ["id"] } }],
  "relations": []
}
TEXT
  echo 'CREATE TABLE customers (id integer PRIMARY KEY, phone text);' >db/migrations/0001_first.sql
  empty_db
  expect_step 0 "$example" "$migrate_step"
  expect_step 1 "$example" "$compare_step"
  grep -q -e '--rename customers.tel=customers.phone' "$log/out" || fail "改名の指定が結果に出ない"
  expect_script 1 "$work/rename.sh"
  grep -q '違い 1 件' "$log/out" || fail "改名のほかに違いが出る"

  # alter の要約に出た指定を、端末に貼るのと同じように使う。特別な文字を含む名前でも、そのまま動く
  cat >db/migrations/0002_odd.sql <<'TEXT'
ALTER TABLE customers ADD COLUMN "it's $HOME `id` ""x"" #1" integer, ADD COLUMN "postgres://注文 \ !*" integer;
INSERT INTO customers VALUES (1, '090');
TEXT
  empty_db
  expect_step 0 "$example" "$migrate_step"
  echo 'kasasagi alter db/myapp.kasasagi.json --db' >"$log/run.sh"
  expect_script 3 "$log/run.sh"
  options=$(sed -n -e 's/^ *改名なら //p' -e 's/^ *含めるには //p' "$log/err" | tr '\n' ' ')
  [ "$(echo "$options" | grep -o -e '--[a-z]*' | tr '\n' ' ')" = "--include --include --rename " ] || fail "案内が違う: $options"
  # 英語でも、終了コードと、貼り付ける指定が同じこと
  echo 'kasasagi alter db/myapp.kasasagi.json --db --lang en' >"$log/run.sh"
  expect_script 3 "$log/run.sh"
  english=$(sed -n -e 's/^ *If it is a rename: //p' -e 's/^ *To include it: //p' "$log/err" | tr '\n' ' ')
  [ "$english" = "$options" ] || fail "英語の案内の指定が違う: $english"
  printf 'kasasagi alter db/myapp.kasasagi.json --db --output change.sql %s\n' "$options" >"$log/run.sh"
  expect_script 0 "$log/run.sh"
  psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --file=change.sql >"$log/out" 2>&1 || fail "案内した変更の SQL が失敗する"
  expect_step 0 "$example" "$compare_step"
  rm db/migrations/0002_odd.sql

  # 確認済みにする。ツールのテーブルと、DB が書き直したビュー
  cp "$root/examples/library-views.kasasagi.json" db/myapp.kasasagi.json
  kasasagi ddl db/myapp.kasasagi.json --output db/migrations/0001_first.sql 2>/dev/null
  echo 'CREATE TABLE schema_migrations (version text PRIMARY KEY);' >db/migrations/0002_tool.sql
  empty_db
  expect_step 0 "$example" "$migrate_step"
  expect_step 1 "$example" "$compare_step"
  expect_script 3 "$work/accept-table.sh"
  expect_step 3 "$example" "$compare_step"
  views=$(sed -n 's/.* id=\(view:[^ ]*:sql\)$/\1/p' "$log/out")
  [ -n "$views" ] || fail "要確認のビューがない"
  accept=
  for id in $views; do accept="$accept --accept $id"; done
  sed "s/ --accept view:monthly_sales:sql/$accept/" "$work/accept-view.sh" >"$log/run.sh"
  grep -qF -e "$accept" "$log/run.sh" || fail "手引きの --accept の例が変わっている"
  expect_script 0 "$log/run.sh"
  [ -s db/myapp.kasasagi-reviewed.json ] || fail "確認済みの記録がモデルの隣にない"
  expect_step 0 "$example" "$compare_step"
  echo "OK: PostgreSQL の手順"
}

# --- MySQL、MariaDB、SQLite ---

small_repo() { # 引数: DB の種類 [フォルダの名前]
  repo "${2:-$1}"
  cat >db/myapp.kasasagi.json <<TEXT
{
  "format": "kasasagi",
  "formatVersion": 2,
  "name": "myapp",
  "database": "$1",
  "tables": [{ "name": "items", "columns": [{ "name": "id", "type": "integer", "notNull": true }, { "name": "name", "type": "varchar(20)" }], "primaryKey": { "columns": ["id"] } }],
  "relations": []
}
TEXT
  echo 'CREATE TABLE items (id integer NOT NULL PRIMARY KEY, name varchar(20));' >db/migrations/0001_first.sql
}
drift() { # 引数: 手順の例 比べるステップのある例。0 になることを確かめたあと、移行だけを変える
  expect_step 0 "$example" "$check_step"
  expect_step 0 "$1" "$migrate_step"
  expect_step 0 "$2" "$compare_step"
  rm db/migrations/0001_first.sql
  echo 'ALTER TABLE items ADD COLUMN price integer;' >db/migrations/0002_price.sql
  expect_step 0 "$1" "$migrate_step"
  expect_step 1 "$2" "$compare_step"
  grep -q 'id=column:items.price' "$log/out" || fail "ずれが結果に出ない"
}

test_mysql() { # 引数: mysql か mariadb、コンテナ
  small_repo "$1"
  wait_db "$2"
  for line in $(variables "$work/mysql.yml" '    env:'); do export "${line?}"; done
  MYSQL_TCP_PORT=$(port_of "$2" 3306)
  export MYSQL_TCP_PORT
  drift "$work/mysql.yml" "$example"
  echo "OK: $1 の手順"
}
test_sqlite() {
  # 手引きの手順は、言語によらず、同じ終了コードと id になる
  local language
  for language in ja en; do
    export KASASAGI_LANG=$language
    small_repo sqlite "sqlite-$language"
    export RUNNER_TEMP=$work/temp-$language # DB のファイルを、言語ごとに空から作る
    mkdir "$RUNNER_TEMP"
    drift "$work/sqlite.yml" "$work/sqlite.yml"
    case $language in
      ja) grep -q '^違い 1 件' "$log/out" || fail "日本語で出ない" ;;
      en) grep -q '^Differences: 1$' "$log/out" || fail "英語で出ない" ;;
    esac
  done
  echo "OK: sqlite の手順(日本語と英語)"
}

# 組ごとに別のシェルで動かす。イメージは先に作っておき、同時に作らせない
./kasasagi check examples/shop.kasasagi.json >/dev/null
pids=
(trap - EXIT; test_postgresql) & pids="$pids $!"
(trap - EXIT; test_mysql mysql "$my"; test_mysql mariadb "$maria"; test_sqlite) & pids="$pids $!"
failed=0
for pid in $pids; do wait "$pid" || failed=1; done
exit "$failed"
