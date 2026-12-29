#!/usr/bin/env bash
# 配布用のパッケージを作り、入れて動かす。入れるのは、通信できないコンテナの中だけで、ホストには入れない。
# 引数の e2e で、画面テストと起動のテストのうち、フォルダの範囲、作成、保存、最近使ったファイルを確かめるものを、
# 入れたパッケージに流す。引数を省くと、それ以外の検査をする。コンテナごとに CPU とメモリの上限を付けて、少しずつ並べて動かす。
# macOS 標準の bash 3.2 でも動く書き方にしている。
set -euo pipefail
cd "$(dirname "$0")/.."
# 期待値は日本語。ほかの言語は、確かめるところで選ぶ
export KASASAGI_LANG=ja
root=$(pwd -P)
owner=$(id -u):$(id -g)

# bin/kasasagi.js の、版が合わないときの文だけを確かめる古い Node.js。新しい版に上げる必要はない
OLD_NODES="node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293"

work=$(cd "$(mktemp -d)" && pwd -P)
containers=
cleanup() {
  # shellcheck disable=SC2086
  [ -z "$containers" ] || docker rm --force --volumes $containers >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
fail() {
  echo "失敗: $1" >&2
  cat "$work/out" "$work/err" >&2 2>/dev/null || true
  exit 1
}

# 自分で作らないイメージを、検査の前に用意する。検査の途中で取りに行くと、その表示が検査する出力に混ざる
prepare() { # 引数: イメージ…
  local image
  for image in "$@"; do
    docker image inspect "$image" >/dev/null 2>&1 && continue
    docker pull --quiet "$image" >/dev/null 2>"$work/pull" || {
      echo "検査を始められません。イメージを取れませんでした: $image" >&2
      cat "$work/pull" >&2
      exit 1
    }
  done
}

# 用意したイメージだけを使う。用意に漏れがあれば、取りに行かずに失敗する
run() { docker run --pull never "$@"; }

# 外と通信できないコンテナで動かす。リポジトリは読み取り専用で見せる。使った後には何も残らない
offline() { # 引数: docker run に足す指定 … -- イメージ コマンド…
  local options
  options=()
  while [ "$1" != -- ]; do
    options+=("$1")
    shift
  done
  shift
  run --rm --init --network none --cap-drop ALL --security-opt no-new-privileges \
    --user "$owner" --cpus 1 --memory 1g --env NO_COLOR=1 --env KASASAGI_LANG \
    --volume "$root:/work/app:ro" --workdir /work/app \
    --volume "$work/first:/package:ro" --env "KASASAGI_TGZ=/package/$name" ${options[@]+"${options[@]}"} "$@"
}

export HOST_UID=${owner%:*} HOST_GID=${owner#*:}
docker build --quiet --target node24 --file docker/Dockerfile --tag kasasagi-node24:local . >/dev/null
oldest=kasasagi-node24:local
newest=kasasagi-dev:local
latest24=$(docker compose --profile package config --images node-24)

if [ "${1:-}" = e2e ]; then
  # 古いほうの Node.js で動かす。テストの道具は 26 のまま
  mkdir "$work/first"
  run --rm --init --network none --cap-drop ALL --security-opt no-new-privileges --user "$owner" \
    --cpus 2 --memory 2g --volume "$root:/work/app:ro" --volume "$work/first:/out" \
    "$newest" node scripts/build-package.ts /out >"$work/out" 2>&1 || fail "作れない"
  name=$(cd "$work/first" && echo *.tgz)
  # あとの指定が勝つので、CPU とメモリは、画面テストと同じ上限にする
  offline --cpus "${E2E_CPUS:-3}" --memory 4g --shm-size 1g \
    --env KASASAGI_NODE=/opt/node24/bin/node --env "KASASAGI_PACKAGE=/tmp/入れた 場所/node_modules/kasasagi/bin/kasasagi.js" \
    -- kasasagi-e2e:local sh -c 'mkdir "/tmp/入れた 場所" && cd "/tmp/入れた 場所" &&
      npm install --offline --no-audit --no-fund "$KASASAGI_TGZ" && cd /work/app &&
      npm run -s test:server -- test/server/start.test.ts &&
      npm run -s test:e2e -- start.spec.ts open.spec.ts create.spec.ts'
  exit
fi

image_of() { docker compose config --images "$1"; }
postgres_image=$(image_of db-new)
mysql_image=$(image_of mysql-97)
# shellcheck disable=SC2086
prepare $OLD_NODES "$latest24" "$postgres_image" "$mysql_image"

# --- 作る。置き場所、利用者、日時、ホストの名前を変えて 2 回作り、同じ中身になること ---

mkdir "$work/first" "$work/second"
chmod 777 "$work/second"
make() { # 引数: 出力先 ソースを見せる場所 docker run に足す指定…
  local out=$1 at=$2
  shift 2
  run --rm --init --network none --cap-drop ALL --security-opt no-new-privileges --cpus 2 --memory 2g \
    --volume "$root:$at:ro" --workdir "$at" --volume "$work/$out:/out" "$@" \
    "$newest" node scripts/build-package.ts /out >"$work/$out.log" 2>&1
}
make first /work/app --user "$owner" &
first=$!
make second "/work/別の 場所/kasasagi" --user 12345:12345 --hostname another --env TZ=Asia/Tokyo --env HOME=/tmp/other &
second=$!
wait "$first" || { cat "$work/first.log" >&2; exit 1; }
wait "$second" || { cat "$work/second.log" >&2; exit 1; }
name=$(cd "$work/first" && echo *.tgz)
cmp "$work/first/$name" "$work/second/$name" || fail "同じソースから、違うパッケージができた"
echo "作った: $name($(wc -c <"$work/first/$name" | tr -d ' ') バイト)。2 回作って、同じ中身"

# --- 版が合わない Node.js と、root ---

mkdir "$work/open"
tar -xzf "$work/first/$name" -C "$work/open"
printf '%s\n' "$OLD_NODES" >"$work/nodes"
while read -r image; do
  for args in "check x.kasasagi.json" "--version" ""; do
    code=0
    # shellcheck disable=SC2086
    offline --volume "$work/open/package:/kasasagi:ro" -- "$image" node /kasasagi/bin/kasasagi.js $args \
      >"$work/out" 2>"$work/err" </dev/null || code=$?
    [ "$code" = 2 ] || fail "$image: 終了コードが 2 でなく $code"
    grep -F "Node.js 24.15 以上の 24 系か、26 系が必要です" "$work/err" >/dev/null || fail "$image: 必要な版を出さない"
    grep -F "requires Node.js 24 (24.15 or later) or 26" "$work/err" >/dev/null || fail "$image: 必要な版を、英語で出さない"
    [ "$(wc -l <"$work/err" | tr -d ' ')" = 4 ] || fail "$image: 余計なものが出た"
  done
done <"$work/nodes"
echo "OK 古い Node.js では、必要な版を出して 2 で終わる"

warned() { # 引数: 利用者。画面を起動して、root の警告が出たかを終了コードで返す
  offline --user "$1" --volume "$work/open/package:/kasasagi:ro" -- "$newest" \
    sh -c 'timeout 5 node /kasasagi/bin/kasasagi.js /tmp/x.kasasagi.json --no-open; [ $? = 124 ]' \
    >"$work/out" 2>"$work/err" || fail "起動しない"
  grep "root で動いています" "$work/err" >/dev/null
}
warned 0:0 || fail "root で起動しても、警告しない"
! warned "$owner" || fail "root でないのに、警告する"
echo "OK root で画面を起動したときだけ、警告する"

# --- 中身と、入れて動かすこと ---

# ほかの検査と並べるので、コンテナの数を 3 つまでにする
offline -- "$newest" node --test --test-reporter=dot test/package/contents.test.ts >"$work/contents" 2>&1 ||
  { cat "$work/contents" >&2; fail "パッケージの中身"; }
echo "OK 中身"
pids=
for image in "$oldest" "$latest24" "$newest"; do
  log=$work/$(echo "$image" | tr '/:@' '___')
  offline -- "$image" node --test --test-reporter=spec test/package/installed.test.ts >"$log" 2>&1 &
  pids="$pids $!=$log"
done
for entry in $pids; do
  wait "${entry%%=*}" || {
    cat "${entry#*=}" >&2
    fail "入れて動かす検査"
  }
done
echo "OK Node.js 24.15.0、24 系の新しい版、26 で、入れて動かす"

# --- 本物の DB。DB のコンテナのネットワークに入るので、外とは通信できず、127.0.0.1 の DB だけにつながる ---

postgres=$(run --detach --network none --memory 512m --tmpfs /var/lib/postgresql \
  --security-opt no-new-privileges --env POSTGRES_HOST_AUTH_METHOD=trust "$postgres_image" \
  postgres -c fsync=off -c full_page_writes=off)
containers=$postgres
mysql=$(run --detach --network "container:$postgres" --memory 768m --tmpfs /var/lib/mysql \
  --security-opt no-new-privileges --env MYSQL_ALLOW_EMPTY_PASSWORD=1 "$mysql_image" \
  --skip-log-bin --skip-performance-schema --skip-mysqlx --innodb-buffer-pool-size=64M \
  --innodb-flush-log-at-trx-commit=0 --innodb-doublewrite=OFF)
containers="$containers $mysql"
runner=$(run --detach --init --network "container:$postgres" --cap-drop ALL --security-opt no-new-privileges \
  --user "$owner" --cpus 1 --memory 1g --volume "$root:/repo:ro" --volume "$work/first:/package:ro" \
  --env HOME=/tmp/home --env KASASAGI_LANG --env PGHOST=127.0.0.1 --env PGUSER=postgres --env PGDATABASE=postgres \
  --env MYSQL_HOST=127.0.0.1 --env MYSQL_USER=root --env MYSQL_DATABASE=app "$oldest" sleep 600)
containers="$containers $runner"

ready() { # 引数: 名前 確かめるコマンド…
  local label=$1 count=0
  shift
  until "$@" >/dev/null 2>&1; do
    count=$((count + 1))
    [ "$count" -lt 90 ] || fail "$label が起動しない"
    sleep 1
  done
}
sql_postgres() { docker exec -i "$postgres" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
sql_mysql() { docker exec -i "$mysql" mysql -h 127.0.0.1 -u root --default-character-set=utf8mb4 "$@"; }
ready PostgreSQL docker exec "$postgres" pg_isready -h 127.0.0.1 -U postgres
ready MySQL sql_mysql -e "create database if not exists app"

docker exec "$runner" sh -c 'mkdir /tmp/work && cd /tmp/work && npm install --offline --no-audit --no-fund /package/*.tgz >/dev/null &&
  cp /repo/examples/shop.kasasagi.json /repo/test/package/mysql.kasasagi.json .'
kasasagi() { # 引数: 期待する終了コード 引数…。標準出力は $work/out に入れる
  local expected=$1 code=0
  shift
  docker exec --workdir /tmp/work "$runner" node_modules/.bin/kasasagi "$@" >"$work/out" 2>"$work/err" || code=$?
  [ "$code" = "$expected" ] || fail "kasasagi $*: 終了コードが $expected でなく $code"
}
kasasagi 0 check shop.kasasagi.json
kasasagi 0 ddl shop.kasasagi.json
sql_postgres <"$work/out"
kasasagi 0 compare shop.kasasagi.json --db
sql_postgres -c "alter table orders drop column ordered_at"
kasasagi 1 compare shop.kasasagi.json --db
# デフォルトが now() なので、行を書き直すことがある変更として、指定されるまで SQL に含めない
kasasagi 3 alter shop.kasasagi.json --db
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)
grep -qF "https://github.com/yhsgw/kasasagi/blob/v$version/docs/safe-changes.md" "$work/out" || fail "alter が、この版の文書を案内していない"
kasasagi 3 alter shop.kasasagi.json --db --lang en
grep -qF "https://github.com/yhsgw/kasasagi/blob/v$version/docs/en/safe-changes.md" "$work/out" || fail "英語の alter が、英語の文書を案内していない"
kasasagi 0 alter shop.kasasagi.json --db --include column:orders.ordered_at
sql_postgres <"$work/out"
kasasagi 0 compare shop.kasasagi.json --db

kasasagi 0 ddl mysql.kasasagi.json
sql_mysql app <"$work/out"
kasasagi 0 compare mysql.kasasagi.json --db
sql_mysql app -e "alter table customers drop column name"
kasasagi 1 compare mysql.kasasagi.json --db
echo "OK PostgreSQL と MySQL で、check、ddl、compare、alter"
