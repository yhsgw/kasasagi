#!/usr/bin/env bash
# 起動スクリプト ./kasasagi の、リンク、ポート、ブラウザの自動起動を確かめる。
# ブラウザの代わりに、渡された URL を記録するだけのコマンドを PATH に置く。本物のブラウザは開かない。
# macOS 標準の bash 3.2 でも動く書き方にしている。
set -euo pipefail
cd "$(dirname "$0")/.."
# 期待値は日本語。ほかの言語は、確かめるところで選ぶ
export KASASAGI_LANG=ja
repository=$(pwd -P)

work=$(cd "$(mktemp -d)" && pwd -P)
holder=
pids=
cleanup() {
  # shellcheck disable=SC2086
  [ -z "$pids" ] || kill $pids 2>/dev/null || true
  # 途中で失敗したときに残る、この検査が起動したコンテナ
  local id
  # この検査のフォルダを渡されたコンテナだけを止める
  for id in $(docker ps --quiet --filter ancestor=kasasagi:local); do
    ! docker inspect --format '{{range .Mounts}}{{println .Source}}{{end}}' "$id" 2>/dev/null | grep -F "$work/" >/dev/null ||
      docker stop -t 1 "$id" >/dev/null 2>&1 || true
  done
  [ -z "$holder" ] || docker rm --force "$holder" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
fail() {
  echo "失敗: $1" >&2
  cat "$work"/out* "$work"/err* "$work"/opened* >&2 2>/dev/null || true
  exit 1
}
# 引数のプロセスが終わるのを待ち、その終了コードを返す。30 秒で終わらなければ、待ち続けずに失敗にする
ended() {
  local count=0
  while kill -0 "$1" 2>/dev/null; do
    count=$((count + 1))
    [ "$count" -lt 300 ] || fail "30 秒たっても終わらない"
    sleep 0.1
  done
  wait "$1"
}
has() { case "$1" in *"$2"*) ;; *) fail "$3" ;; esac }
lacks() { case "$1" in *"$2"*) fail "$3" ;; esac }

# docker の代わり。渡された引数を 1 行ずつ出すだけ。FAKE_CODE があれば、理由を出してその番号で終わる
mkdir -p "$work/fake" "$work/path"
cat >"$work/fake/docker" <<'FAKE'
#!/bin/sh
[ "$1" = version ] || echo "$1" >>"$FAKE_LOG"
[ "$1" = build ] && { shift; printf '%s\n' "$@" >"$FAKE_LOG.build"; exit 0; }
[ -z "${FAKE_CODE:-}" ] || { echo "docker の理由" >&2; exit "$FAKE_CODE"; }
[ "$1" = run ] && printf '%s\n' "$@"
exit 0
FAKE
chmod +x "$work/fake/docker"
export FAKE_LOG="$work/fake/log"
run() { # 引数: 期待する終了コード コマンド…。docker の代わりを使い、出力を $out に、標準エラーを $err に入れる
  local expected=$1 actual=0
  shift
  : >"$FAKE_LOG"
  PATH="$work/fake:$PATH" "$@" >"$work/out" 2>"$work/err" </dev/null || actual=$?
  out=$(cat "$work/out")
  err=$(cat "$work/err")
  [ "$actual" = "$expected" ] || fail "終了コードが $expected でなく $actual: $*"
}

# --- PATH に置いたリンク ---
mkdir -p "$work/置き 場"
cp examples/shop.kasasagi.json "$work/a.kasasagi.json"
ln -s "$repository/kasasagi" "$work/path/kasasagi"
ln -s ../path/kasasagi "$work/置き 場/二重"
ln -s "$repository" "$work/置き 場/リポジトリ"
ln -s リポジトリ/kasasagi "$work/置き 場/途中"
for link in "$work/path/kasasagi" "$work/置き 場/二重" "$work/置き 場/途中"; do
  run 0 "$link" check "$work/a.kasasagi.json"
  [ "$(tail -n 1 "$FAKE_LOG.build")" = "$repository" ] || fail "リンクから呼ぶと、ソースの場所を取り違える: $link"
done
(cd "$work" && PATH="$work/path:$PATH" run 0 kasasagi a.kasasagi.json)
[ "$(tail -n 1 "$FAKE_LOG.build")" = "$repository" ] || fail "PATH から呼ぶと、ソースの場所を取り違える"
echo "OK: PATH に置いたリンクからの起動"

# --- リンクになっているモデル ---
mkdir -p "$work/本物" "$work/リンク"
cp examples/shop.kasasagi.json "$work/本物/shop.kasasagi.json"
link=$work/リンク/x.kasasagi.json
ln -s ../本物/shop.kasasagi.json "$link"
run 0 ./kasasagi "$link"
has "$out" "\"source=$work/本物\",\"target=/data$work/本物\"" "リンクの先のフォルダを渡していない"
has "$out" "\"source=$work/リンク\",\"target=/data$work/リンク\"" "リンクのあるフォルダを渡していない"
expected=$(printf '%s\n' "/data$work/本物/shop.kasasagi.json" --only "/data$work/本物/shop.kasasagi.json" --range "/data$work/リンク")
has "$out" "$expected" "リンクの先のファイルだけを開けるようにしていない"
run 0 ./kasasagi check "$link"
has "$out" "\"source=$work/本物/shop.kasasagi.json\",\"target=/model/x.kasasagi.json\",readonly" "check に、リンクの先を渡していない"
run 0 ./kasasagi compare "$link" --with "$link" --accept x
has "$out" "\"source=$work/本物/shop.kasasagi.json\",\"target=/with/x.kasasagi.json\",readonly" "比べる相手に、リンクの先を渡していない"
has "$out" "\"source=$work/本物\",\"target=/reviewed\"" "記録を、本当のファイルの隣に置いていない"
has "$out" "--reviewed=/reviewed/shop.kasasagi-reviewed.json" "記録の名前が違う"
# 取り込めなかったものの記録。あれば、本当のファイルの隣のものを、モデルの名前に合わせて渡す
record=$work/本物/shop.kasasagi-not-imported.json
run 0 ./kasasagi ddl "$link"
lacks "$out" "not-imported" "ない記録を渡している"
for command in check ddl; do
  echo '{}' >"$record"
  run 0 ./kasasagi "$command" "$link"
  has "$out" "\"source=$record\",\"target=/model/x.kasasagi-not-imported.json\",readonly" "$command に、記録を渡していない"
  rm "$record"
  ln -s ../本物/record.json "$record"
  echo '{}' >"$work/本物/record.json"
  run 0 ./kasasagi "$command" "$link"
  has "$out" "\"source=$work/本物/record.json\",\"target=/model/x.kasasagi-not-imported.json\",readonly" "$command に、記録のリンクの先を渡していない"
  rm "$work/本物/record.json"
  # 先がなければ、記録がないとはみなさない
  [ "$command" = check ] && expected=0 || expected=2
  run "$expected" ./kasasagi "$command" "$link"
  has "$err" "ファイルがありません" "$command が、先のない記録のリンクを、「記録がない」と扱っている"
  rm "$record"
done
ln -s ../本物/new.sql "$work/リンク/out.sql"
run 0 ./kasasagi ddl "$link" --output "$work/リンク/out.sql"
has "$out" "\"source=$work/本物\",\"target=/output\"" "--output に、リンクの先のフォルダを渡していない"
has "$out" "--output=/output/new.sql" "--output の名前が違う"
ln -s ない.kasasagi.json "$work/リンク/none.kasasagi.json"
ln -s loop.kasasagi.json "$work/リンク/loop.kasasagi.json"
echo 'himitsu' >"$work/本物/ほか.txt"
ln -s ../本物/ほか.txt "$work/リンク/text.kasasagi.json"
for bad in "none リンクの先のファイルがありません" "loop リンクが循環しています" "text リンクの先のファイルの名前も"; do
  run 2 ./kasasagi "$work/リンク/${bad%% *}.kasasagi.json"
  has "$err" "${bad#* }" "断る理由が出ない: $bad"
  [ ! -s "$FAKE_LOG" ] || fail "断る前に docker を動かしている: $bad"
done
run 2 ./kasasagi check "$work/リンク/none.kasasagi.json"
run 2 ./kasasagi check "$work/リンク/loop.kasasagi.json"
has "$err" "リンクが循環しています" "check で、断る理由が出ない"
ln -s ない.json "$work/本物/shop.kasasagi-reviewed.json"
run 2 ./kasasagi compare "$link" --with "$link"
has "$err" "ファイルがありません" "先のない記録のリンクを、「記録がない」と扱っている"
rm "$work/本物/shop.kasasagi-reviewed.json"
echo "OK: リンクになっているモデル"

# --- 複数のファイルとフォルダ ---
mounted() { printf '%s\n' "$out" | grep -A 1 -x -- --mount | grep '/data/' || true; }
bind() { printf 'type=bind,"source=%s","target=/data%s"\n' "$1" "$1"; }
odd="$work/設計, 1 \"A\" 'b' \$x"
mkdir -p "$odd/中/奥" "$work/入れ子/下" "$work/home/proj" "$work/check"
cp examples/shop.kasasagi.json "$odd/shop.kasasagi.json"
cp examples/shop.kasasagi.json "$work/入れ子/下/shop.kasasagi.json"
ln -s 入れ子 "$work/別名"
run 0 ./kasasagi "$odd" "$work/入れ子/下/shop.kasasagi.json" "$work/new.kasasagi.json"
# 上のフォルダを渡していれば、その中のものは、分けて渡さない
[ "$(mounted)" = "$(bind "$work")" ] || fail "入れ子のフォルダを、分けて渡している"
quoted=$(printf '%s' "$odd" | sed 's/"/""/g')
run 0 ./kasasagi "$odd" "$odd/中" "$work/別名/下" "$work/入れ子/下/shop.kasasagi.json" "$odd/../入れ子"
[ "$(mounted)" = "$(bind "$quoted")
$(bind "$work/入れ子")" ] || fail "フォルダの渡し方が違う: $(mounted)"
has "$out" "$(printf '%s\n' "/data$odd" "/data$odd/中" "/data$work/入れ子/下" "/data$work/入れ子/下/shop.kasasagi.json" "/data$work/入れ子")" "開くものの順番か、場所が違う"
# 省くと、今いるフォルダ。端末がなければ断る
run 2 ./kasasagi
[ ! -s "$FAKE_LOG" ] || fail "端末がないのに、省いたままで起動している"
run 0 ./kasasagi "$work/check"
# 正しくないものが 1 つでもあれば起動せず、理由をすべて出す
run 2 ./kasasagi "$odd" "$work/ない" "$work/ない/x.kasasagi.json" "$work/本物/ほか.txt" "$work/リンク/loop.kasasagi.json" /
for reason in "フォルダがありません: $work/ない(" "フォルダがありません: $work/ない
" "終わるようにしてください: $work/本物/ほか.txt" "リンクが循環しています" "/ は、コンテナに渡せません"; do
  has "$err" "$reason" "断る理由が出ない: $reason"
done
[ ! -s "$FAKE_LOG" ] || fail "断る前に docker を動かしている"
# DB の接続情報は、渡したモデルの種類の分だけ。フォルダを渡したら、どの種類か分からないので、すべて
sed 's/"postgresql"/"mysql"/' examples/shop.kasasagi.json >"$work/my.kasasagi.json"
export PGHOST=a MYSQL_HOST=b
run 0 ./kasasagi "$work/my.kasasagi.json"
lacks "$out" PGHOST "MySQL のモデルだけなのに、PostgreSQL の接続先を渡している"
for given in "$work/a.kasasagi.json" "$odd"; do
  run 0 ./kasasagi "$work/my.kasasagi.json" "$given"
  has "$out" PGHOST "PostgreSQL の接続先を渡していない"
  has "$out" MYSQL_HOST "MySQL の接続先を渡していない"
done
unset PGHOST MYSQL_HOST
# 名前の終わりの改行が落ちて、似た名前の別のフォルダを渡さない
ended="$work/末尾
"
mkdir "$ended" "$work/末尾"
cp examples/shop.kasasagi.json "$ended/shop.kasasagi.json"
run 2 ./kasasagi "$ended"
run 2 ./kasasagi "$ended/shop.kasasagi.json"
[ ! -s "$FAKE_LOG" ] || fail "別のフォルダを渡している"
rm -r "$ended"
# ホームの全体を渡すときは、知らせる。その中のフォルダなら、何も言わない
HOME=$work/home run 0 ./kasasagi "$work/home"
has "$err" "ホームのフォルダ全体を、コンテナに渡します" "ホームの全体を渡すことを知らせない"
has "$out" "$(printf '%s\n' --home "$work/home")" "ホームの場所を渡していない"
HOME=$work/home run 0 ./kasasagi "$work/home/proj"
lacks "$err" "ホームのフォルダ全体" "ホームの中のフォルダだけなのに、全体を渡すと言っている"
echo "OK: 複数のファイルとフォルダ"

# --- 端末につながっていないとき ---
for option in "" --no-open; do
  # shellcheck disable=SC2086
  DISPLAY=:0 run 0 ./kasasagi "$work/a.kasasagi.json" $option
  lacks "$out" KASASAGI_CODE "端末がないのに、合言葉を作っている"
done

# --- 起動できないとき ---
# ポートのほかの理由では、やり直さず、理由と終了コードをそのまま伝える
for code in 125 126 2 1; do
  FAKE_CODE=$code run "$code" ./kasasagi "$work/a.kasasagi.json"
  has "$err" "docker の理由" "docker の理由が出ない"
  lacks "$err" "やり直します" "ポートのほかの理由なのに、やり直している"
  [ "$(grep -c run "$FAKE_LOG")" = 1 ] || fail "docker を何度も動かしている: $code"
done
echo "OK: 起動できないとき"

# --- 日本語と英語の文 ---
# 値は、命令、書式、値の場所として働く文字が入っていても、そのまま出る
strange='$(touch hacked) `touch hacked` %s%n {1}{2} & \1 '"'"'"'
for language in ja en; do
  export KASASAGI_LANG=$language
  copy=$work/写し-$language
  mkdir -p "$copy/docker" "$copy/$strange"
  cp -R docker/messages "$copy/docker/"
  cp kasasagi "$copy/kasasagi"
  run 2 "$copy/kasasagi" check "$copy/$strange.kasasagi.json"
  case $language in
    ja) expected="ファイルがありません: $copy/$strange.kasasagi.json" ;;
    en) expected="File not found: $copy/$strange.kasasagi.json" ;;
  esac
  [ "$err" = "$expected" ] || fail "$language: 値がそのまま出ない"
  run 2 "$copy/kasasagi" "$copy/$strange" "$copy/なし $strange" "$copy/$strange/x/a.kasasagi.json" "$copy/kasasagi"
  has "$err" "$copy/なし $strange" "$language: 断る理由に、値がそのまま出ない"
  has "$err" "$copy/$strange/x" "$language: 断る理由に、値がそのまま出ない"
  [ -z "$(find "$copy" "$repository" -maxdepth 1 -name 'hacked*')" ] || fail "$language: 値を命令として動かしている"
  # 端末への命令と改行は、コマンドと同じ見える形で出る
  for given in "check " ""; do
    # shellcheck disable=SC2086
    run 2 "$copy/kasasagi" $given"$copy/x"$'\033[2J\n::error::\302\233\342\200\256\177.kasasagi.json/a.kasasagi.json'
    has "$err" "$copy/x\\u001b[2J\\n::error::\\u009b\\u202e\\u007f.kasasagi.json" "$language: 制御文字が見える形にならない"
    [ "$(wc -l <"$work/err" | tr -d ' ')" = 1 ] || fail "$language: 値の改行で行が分かれている"
  done
  # 認証情報は、環境変数の名前だけを渡し、値はどこにも出さない
  run 2 "$copy/kasasagi" compare "$work/a.kasasagi.json" --db --password=himitsu
  lacks "$out$err" himitsu "$language: 引数のパスワードが出ている"
  export PGHOST=db.himitsu.example PGUSER=himitsu-user PGPASSWORD=himitsu-password
  for given in "compare $work/a.kasasagi.json --db" "alter $work/a.kasasagi.json --db" "$work/a.kasasagi.json"; do
    # shellcheck disable=SC2086
    run 0 "$copy/kasasagi" $given
    lacks "$out$err" himitsu "$language: 接続先か認証情報が出ている"
  done
  FAKE_CODE=125 run 2 "$copy/kasasagi" compare "$work/a.kasasagi.json" --db
  lacks "$out$err" himitsu "$language: 失敗したときに、接続先か認証情報が出ている"
  unset PGHOST PGUSER PGPASSWORD
  for given in --help "compare --help"; do
    # shellcheck disable=SC2086
    run 0 "$copy/kasasagi" $given
    has "$out" "./kasasagi" "$language: 使い方が出ない"
    [ "$language" = ja ] || lacks "$out" "使い方" "英語にならない"
  done
  # 決めた言語を、コンテナにも伝える。--lang そのものは渡さない
  for given in "check $work/a.kasasagi.json" "$work/a.kasasagi.json"; do
    # shellcheck disable=SC2086
    run 0 "$copy/kasasagi" $given
    has "$out" "KASASAGI_LANG=$language" "$language: 言語をコンテナに伝えない"
    for other in ja en; do
      # shellcheck disable=SC2086
      run 0 "$copy/kasasagi" $given --lang "$other"
      has "$out" "KASASAGI_LANG=$other" "$language: --lang の言語をコンテナに伝えない"
      lacks "$out" "--lang" "$language: --lang をコンテナに渡している"
    done
    # shellcheck disable=SC2086
    run 2 "$copy/kasasagi" $given --lang "../../$strange"
    lacks "$out$err" touch "$language: 正しくない --lang の値が出ている"
    [ ! -s "$FAKE_LOG" ] || fail "$language: --lang の値が正しくないのに、docker を動かした"
  done
  run 0 env KASASAGI_LANG="../../$strange" LC_ALL="$language" "$copy/kasasagi" check "$work/a.kasasagi.json"
  has "$out" "KASASAGI_LANG=$language" "$language: 知らない KASASAGI_LANG のときに、次の決まりに進まない"
  # 訳のファイルがなければ、1(違いがある)ではなく 2 で終わる
  rm "$copy/docker/messages/$language.sh"
  run 2 "$copy/kasasagi" check "$work/a.kasasagi.json"
  has "$err" "docker/messages/$language.sh" "$language: 足りないファイルが分からない"
done
export KASASAGI_LANG=ja
echo "OK: 日本語と英語の文"

# --- 本物のコンテナで、端末につないで動かす ---
docker build --quiet --target app --tag kasasagi:local --file docker/Dockerfile . >/dev/null
cat >"$work/path/xdg-open" <<OPEN
#!/bin/sh
echo "\$1" >>"$work/opened"
ps -o pgid= -p \$\$ | tr -d ' ' >"$work/opened-group"
env | grep -c 'KASASAGI_CODE\|himitsu' >"$work/opened-env"
echo "ブラウザの出力"
echo "ブラウザの出力" >&2
sleep 60 &
echo \$! >"$work/opened-pid"
wait
OPEN
chmod +x "$work/path/xdg-open"
ln -s xdg-open "$work/path/open"
on_terminal() { # 引数: コマンド…。端末につないだ形で動かす。標準入力に書いたものは、端末で打ったのと同じになる
  if [ "$(uname -s)" = Linux ]; then
    script -qec "$(printf '%q ' "$@")" /dev/null
  else
    script -q /dev/null "$@"
  fi
}
start() { # 引数: 名前 環境変数の指定… -- 引数…。端末につないで起動し、URL が出るまで待つ。$url と $log に入れる
  local name=$1 settings count=0
  shift
  settings=()
  while [ "$1" != -- ]; do settings+=("$1"); shift; done
  shift
  log=$work/out-$name
  # 後ろのコマンドがログを作る前に読んでも、失敗しないようにする
  : >"$log"
  mkfifo "$work/in-$name"
  env "PATH=$work/path:$PATH" SSH_CONNECTION= DISPLAY=:99 PGPASSWORD=himitsu "${settings[@]}" bash -c \
    "$(declare -f on_terminal); on_terminal \"\$@\"" - "${repository_command:-./kasasagi}" "$@" <"$work/in-$name" >"$log" 2>&1 &
  pid=$!
  pids="$pids $pid"
  exec 5>"$work/in-$name"
  url=
  while [ -z "$url" ]; do
    url=$(sed -n 's/.*\(http:[^ ]*#token=[A-Za-z0-9_-]*\).*/\1/p' "$log")
    count=$((count + 1))
    [ "$count" -lt 600 ] || fail "$name: URL が出ない"
    kill -0 "$pid" 2>/dev/null || [ -n "$url" ] || fail "$name: 起動しない"
    sleep 0.1
  done
}
interrupt() { # Ctrl+C を打って、終わるまで待つ
  printf '\003' >&5
  ended "$pid" || fail "Ctrl+C で終わったときの終了コードが 0 でない"
  exec 5>&-
}
opened() { # ブラウザの代わりが呼ばれるまで待つ
  local count=0
  until [ -s "$work/opened-pid" ]; do
    count=$((count + 1))
    [ "$count" -lt 100 ] || fail "ブラウザを開かない"
    sleep 0.1
  done
}
api() { # 引数: 場所 curl の引数…。応答を $work/body に、番号を標準出力に出す
  local path=$1
  shift
  curl -s -o "$work/body" -w '%{http_code}' -H "Origin: $base" "$@" "$base$path" || true
}
look() { # 引数: 場所。フォルダの中を見て、番号を出す
  api /api/browse -H "x-kasasagi-token: $token" --data "{\"place\":\"$1\"}"
}

rm -f "$work"/opened*
start 自動 -- "$link"
base=${url%/#*}
token=${url#*token=}
opened
pids="$pids $(cat "$work/opened-pid")"
[ "$(wc -l <"$work/opened" | tr -d ' ')" = 1 ] || fail "ブラウザを何度も開いている"
code=$(sed -n "s|^$base/#code=\([0-9a-f]*\)\$|\1|p" "$work/opened")
[ "${#code}" = 48 ] || fail "ブラウザに渡す URL が違う"
[ "$(cat "$work/opened-env")" = 0 ] || fail "ブラウザに、合言葉か DB のパスワードを引き継いでいる"
# 開くコマンドのほかに、合言葉も token も見えない
ps -A -o args= >"$work/processes"
grep -F "$token" "$work/processes" && fail "token がプロセスの一覧に出る"
grep -F "$code" "$work/processes" | grep -v "xdg-open\|/open" && fail "合言葉が、開くコマンドのほかに出る"
grep -F "$code" "$log" && fail "合言葉が端末に出る"
grep -F "ブラウザの出力" "$log" && fail "ブラウザの出力が端末に混ざる"
[ "$(api /api/enter --data "{\"code\":\"ちがう\"}")" = 403 ] || fail "まちがった合言葉を受け付ける"
[ "$(api /api/enter --data "{\"code\":\"$code\"}")" = 200 ] || fail "合言葉を受け付けない"
[ "$(cat "$work/body")" = "{\"token\":\"$token\"}" ] || fail "合言葉で受け取る token が違う"
[ "$(api /api/enter --data "{\"code\":\"$code\"}")" = 403 ] || fail "合言葉を 2 回使える"
# リンクのモデルが、空の新しいモデルになっていないこと
[ "$(api /api/start -H "x-kasasagi-token: $token")" = 200 ] || fail "受け取った token で読めない"
model=$(sed -n 's/.*"open":"\([^"]*\)".*/\1/p' "$work/body")
[ "$(api "/api/models/$model/model" -H "x-kasasagi-token: $token")" = 200 ] || fail "開くモデルを読めない"
grep -q '"fileName":"shop.kasasagi.json","revision":"[0-9a-f]' "$work/body" || fail "リンクの先のモデルを開いていない"
grep -q "\"place\":\"$work/本物/shop.kasasagi.json\"" "$work/body" || fail "ホストの場所で答えていない"
[ "$(look "$work/本物")" = 422 ] || fail "リンクの先のフォルダの中を見せている"
[ "$(look "$work/リンク")" = 200 ] || fail "リンクのあるフォルダを見せない"

# もう 1 つ起動すると、次の空いている番号になる。--no-open では開かず、合言葉も受け付けない
first_port=${base##*:}
first_pid=$pid
exec 6>&5
rm -f "$work"/opened*
start 二つめ -- "$work/a.kasasagi.json" --no-open
base=${url%/#*}
[ "${base##*:}" -gt "$first_port" ] && [ "${base##*:}" -le 5197 ] || fail "次の空いている番号にならない: $base"
[ "$(api /api/enter --data '{"code":""}')" = 403 ] || fail "--no-open なのに、合言葉を受け付ける"
[ ! -e "$work/opened" ] || fail "--no-open なのに、ブラウザを開いている"
interrupt
[ "$(api /)" = 000 ] || fail "Ctrl+C のあとも動いている"
exec 5>&6 6>&-
pid=$first_pid
interrupt
echo "OK: 自動で開く、合言葉、2 つめの起動"

# 複数のフォルダを、本物のコンテナに渡す。記号と改行を含む場所でも、中が見えて、保存できる
line="$work/改
行"
mkdir "$line"
cp examples/shop.kasasagi.json "$line/shop.kasasagi.json"
mkdir -p "$work/外"
cp examples/shop.kasasagi.json "$work/外/x.kasasagi.json"
start 複数 -- "$odd" "$line" "$work/入れ子/下/shop.kasasagi.json" "$work/入れ子" --no-open
base=${url%/#*}
token=${url#*token=}
[ "$(api /api/start -H "x-kasasagi-token: $token")" = 200 ] || fail "渡したものを読めない"
[ "$(grep -o '"kind"' "$work/body" | wc -l | tr -d ' ')" = 4 ] || fail "渡したものの数が違う"
model=$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' "$work/body")
grep -q /data "$work/body" && fail "コンテナの中の場所が出ている"
json=$(printf '%s' "$odd" | sed 's/"/\\"/g')
[ "$(look "$json")" = 200 ] || fail "記号を含むフォルダの中が見えない"
grep -q '"name":"中"' "$work/body" || fail "フォルダの中身が違う"
grep -q '"parent":null' "$work/body" || fail "渡したフォルダより上へ移れる"
[ "$(look "$work/改\\n行")" = 200 ] || fail "改行を含むフォルダの中が見えない"
grep -q '"name":"shop.kasasagi.json"' "$work/body" || fail "改行を含むフォルダのモデルが見えない"
# 入れ子の両方から届いても、同じ番号
[ "$(look "$work/入れ子/下")" = 200 ] || fail "入れ子のフォルダの中が見えない"
grep -q "\"id\":\"$model\"" "$work/body" || fail "同じファイルに、別の番号が付いている"
for outside in "$work" "$work/外" / /app /data "/data$work/入れ子" /etc /proc /tmp "$work/入れ子/../外"; do
  [ "$(look "$outside")" = 422 ] || fail "範囲の外が見える: $outside"
  grep -q /data "$work/body" && fail "コンテナの中の場所が出ている: $outside"
done
[ "$(api /api/open -H "x-kasasagi-token: $token" --data "{\"place\":\"$work/外/x.kasasagi.json\"}")" = 422 ] || fail "範囲の外のモデルを開ける"
# 新しく作る。渡したフォルダの中だけで、保存するまでファイルはできない。最近使ったファイルは、残さず、出さない
create() { # 引数: フォルダの場所 名前
  api /api/create -H "x-kasasagi-token: $token" --data "{\"folder\":\"$1\",\"name\":\"$2\"}"
}
[ "$(create "$work/外" new)" = 422 ] || fail "範囲の外に作れる"
[ "$(create "$work/入れ子" ../外/new)" = 422 ] || fail "名前で、範囲の外に作れる"
[ "$(create "$work/入れ子/下" SHOP)" = 422 ] || fail "同じ名前を断らない"
[ "$(create "$json" 新しい)" = 200 ] || fail "記号を含むフォルダに作れない"
[ ! -e "$odd/新しい.kasasagi.json" ] || fail "保存する前に、ファイルができている"
new=$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' "$work/body")
printf '{"baseRevision":null,"model":%s}' "$(cat examples/shop.kasasagi.json)" >"$work/request"
[ "$(api "/api/models/$new/model" -X PUT -H "x-kasasagi-token: $token" --data-binary "@$work/request")" = 200 ] || fail "新しいモデルを保存できない"
cmp -s "$odd/新しい.kasasagi.json" examples/shop.kasasagi.json || fail "新しいモデルの中身が違う"
[ "$(api /api/recent -H "x-kasasagi-token: $token")" = 200 ] || fail "最近使ったファイルをたずねられない"
[ "$(cat "$work/body")" = '{"recent":[],"any":false}' ] || fail "コンテナで、最近使ったファイルが出る"
interrupt
# 省くと、今いるフォルダ。モデルが 1 つなら、それが開く
repository_command=$repository/kasasagi
cd "$work/入れ子/下"
start 省略 --
cd "$repository"
base=${url%/#*}
token=${url#*token=}
[ "$(api /api/start -H "x-kasasagi-token: $token")" = 200 ] || fail "省いて起動したのに、読めない"
grep -q "\"open\":\"$model\"" "$work/body" || fail "省いて起動したとき、1 つだけのモデルが開かない(番号が変わっている)"
interrupt
unset repository_command
echo "OK: 複数のフォルダを、本物のコンテナで開く"

rm -f "$work"/opened*
# Ctrl+C で止めても、開いたブラウザは終わらない
start 終わらない -- "$work/a.kasasagi.json"
opened
browser=$(cat "$work/opened-pid")
pids="$pids $browser"
interrupt
kill -0 "$browser" 2>/dev/null || fail "Ctrl+C で、ブラウザまで終わっている"
[ "$(cat "$work/opened-group")" != "$(ps -o pgid= -p $$ | tr -d ' ')" ] || fail "ブラウザが同じ組にいる"
kill "$browser"
# 開かない環境
rm -f "$work"/opened*
start SSH SSH_CONNECTION=x -- "$work/a.kasasagi.json"
port=${url%/#*}
grep -q "ssh -L ${port##*:}:127.0.0.1:${port##*:}" "$log" || fail "SSH のときの案内が出ない"
interrupt
if [ "$(uname -s)" = Linux ]; then
  start 画面なし DISPLAY= WAYLAND_DISPLAY= -- "$work/a.kasasagi.json"
  interrupt
fi
[ ! -e "$work/opened" ] || fail "開かない環境で、ブラウザを開いている"
echo "OK: ブラウザを開かない環境"

# 終了の合図でも止まる。待つ間に届いた合図を、docker に伝える
for signal in TERM HUP; do
  ./kasasagi "$work/a.kasasagi.json" >"$work/out-$signal" 2>&1 &
  pid=$!
  pids="$pids $pid"
  count=0
  until grep -q '#token=' "$work/out-$signal"; do
    count=$((count + 1))
    [ "$count" -lt 600 ] || fail "$signal: 起動しない"
    sleep 0.1
  done
  base=$(sed -n 's/.*\(http:[^ ]*\)\/#token=.*/\1/p' "$work/out-$signal")
  kill "-$signal" "$pid"
  ended "$pid" || fail "$signal で終わったときの終了コードが 0 でない"
  [ "$(api /)" = 000 ] || fail "$signal のあとも動いている"
done
echo "OK: 終了の合図"

# 起動に失敗したら、応答を待たずにすぐ終わり、ブラウザを開かない
began=$(date +%s)
actual=0
PATH="$work/fake:$work/path:$PATH" FAKE_CODE=1 SSH_CONNECTION='' DISPLAY=:99 \
  on_terminal ./kasasagi "$work/a.kasasagi.json" >"$work/out" 2>&1 </dev/null || actual=$?
[ "$actual" = 1 ] || fail "起動の失敗が終了コードに出ない: $actual"
[ $(($(date +%s) - began)) -lt 5 ] || fail "起動に失敗したのに、待ち続けている"
[ ! -e "$work/opened" ] || fail "起動に失敗したのに、ブラウザを開いている"

# --- ポート。ホストの番号を使うコンテナで場所をふさぐので、Linux だけ ---
[ "$(uname -s)" = Linux ] || exit 0
holder=kasasagi-test-ports-$$
# 引数の範囲のうち、空いている番号をすべて使う。ほかのプログラムが使っている番号には触らない。
# 検査が途中で止まっても残らないよう、1 分で終わる
cat >"$work/hold" <<'HOLD'
#!/bin/sh
"$REAL_DOCKER" run --detach --rm --init --name "$1" --network host --entrypoint node kasasagi:local -e '
  const [from, to] = process.argv.slice(1).map(Number);
  let left = to - from + 1;
  setTimeout(() => process.exit(), 60_000);
  const done = () => --left || console.log("ready");
  for (let port = from; port <= to; port++)
    require("node:net").createServer().on("error", done).listen(port, "127.0.0.1", done);
' "$2" "$3" >/dev/null
HOLD
chmod +x "$work/hold"
REAL_DOCKER=$(command -v docker)
export REAL_DOCKER
"$work/hold" "$holder" 5178 5197
for _ in $(seq 100); do
  ready=$(docker logs "$holder" 2>&1)
  [ -z "$ready" ] || break
  sleep 0.1
done
[ "$ready" = ready ] || fail "ポートをふさげない: $ready"
run 2 ./kasasagi "$work/a.kasasagi.json"
has "$err" "5178 から 5197 まで、すべて使われています" "空いている番号がない理由が出ない"
[ ! -s "$FAKE_LOG" ] || fail "番号がないのに、docker を動かしている"
run 2 ./kasasagi "$work/a.kasasagi.json" --lang en
has "$err" "Ports 5178 to 5197 are all in use" "英語で、空いている番号がない理由が出ない"
[ ! -s "$FAKE_LOG" ] || fail "英語で、番号がないのに、docker を動かしている"
run 2 ./kasasagi "$work/a.kasasagi.json" --port 5190
has "$err" "ポート 5190 は使われています" "指定した番号が使われている理由が出ない"
run 2 ./kasasagi "$work/a.kasasagi.json" --port 5190 --lang en
has "$err" "Port 5190 is already in use" "英語で、指定した番号が使われている理由が出ない"
docker rm --force "$holder" >/dev/null

# 空いていることを確かめたあとに取られたら、次の番号でやり直す
cat >"$work/fake/docker" <<'FAKE'
#!/bin/sh
[ "$1" = run ] || exit 0
while [ "$1" != --port ]; do shift; done
echo "$2" >>"$FAKE_LOG"
[ "$(wc -l <"$FAKE_LOG")" -eq 1 ] || { echo "port=$2"; exit 0; }
# docker と同じように、断ったあとで待ち受けが始まる。混んでいるとコンテナの起動そのものが遅れるので、動き出すまでは待つ
"$HOLD" "$HOLDER" "$2" "$2" >/dev/null 2>&1
exit "$TAKEN_CODE"
FAKE
for case in "125" "2 --local-db"; do
  # shellcheck disable=SC2086
  set -- $case
  HOLD="$work/hold" HOLDER=$holder TAKEN_CODE=$1 run 0 ./kasasagi "$work/a.kasasagi.json" ${2:+"$2"}
  taken=$(head -n 1 "$FAKE_LOG")
  has "$err" "ポート $taken はほかで使われたので" "取られた番号でやり直すことを知らせない"
  lacks "$out" "port=$taken" "取られた番号を、もう一度使っている"
  has "$out" port= "次の番号で起動しない"
  docker rm --force "$holder" >/dev/null
done
holder=

# 取られた番号に、まだつながらない(または、もう空いた)ときも、docker の理由を見てやり直す
cat >"$work/fake/docker" <<'FAKE'
#!/bin/sh
[ "$1" = run ] || exit 0
while [ "$1" != --port ]; do shift; done
echo "$2" >>"$FAKE_LOG"
[ "$(wc -l <"$FAKE_LOG")" -eq 1 ] || { echo "port=$2"; exit 0; }
echo "docker: Bind for 127.0.0.1:$2 failed: port is already allocated." >&2
exit 125
FAKE
for language in ja en; do
  run 0 ./kasasagi "$work/a.kasasagi.json" --lang "$language"
  taken=$(head -n 1 "$FAKE_LOG")
  case $language in
    ja) expected="ポート $taken はほかで使われたので" ;;
    en) expected="Port $taken was taken by something else" ;;
  esac
  has "$err" "port is already allocated" "$language: docker の理由を出さない"
  has "$err" "$expected" "$language: docker の理由を見て、やり直さない"
  has "$out" port= "$language: 次の番号で起動しない"
  lacks "$out" "port=$taken" "$language: 取られた番号を、もう一度使っている"
done
echo "OK: ポートの選び方"
