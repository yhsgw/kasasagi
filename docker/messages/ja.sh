# shellcheck shell=bash disable=SC2034
# 起動スクリプト ./kasasagi が出す、日本語の文。値の場所は {1}、{2} で示す。
# 書けるのは、' ' で囲んだ文字だけ。命令や変数として働くものを書けないように、" " では囲まず、文の中に ' も書かない。
text_link_loop='リンクが循環しています: {1}'
text_old_image='イメージを更新できなかったので、前に作ったもので起動します'
text_no_certificate='CA 証明書のファイルがありません({1}): {2}'
text_local_db_command='--local-db は Linux 専用です。macOS では、接続先のホスト(PGHOST か MYSQL_HOST)に host.docker.internal を指定してください'
text_local_db_app='--local-db は Linux 専用です。macOS では、取り込み画面のホストに host.docker.internal と入力してください'
text_secret='パスワードと接続先の URL は、引数では受け取りません。環境変数(PGPASSWORD、MYSQL_PWD など)か ~/.pgpass で渡してください'
text_bad_language='--lang に使える値は ja、en です'
text_no_file='ファイルがありません: {1}'
text_no_folder='フォルダがありません: {1}'
text_no_folder_or_file='フォルダがありません: {1}(モデルのファイルなら、名前を .kasasagi.json で終わるようにしてください)'
text_no_value='{1} には値が必要です'
text_unknown_option='知らないオプションです: {1}'
text_one_model='モデルのファイルは 1 つだけ指定してください'
text_one_from='--from に指定できるファイルは 1 つだけです'
text_model_name='モデルのファイルの名前は .kasasagi.json で終わるようにしてください'
text_model_name_of='モデルのファイルの名前は .kasasagi.json で終わるようにしてください: {1}'
text_not_for_command='{1} では使えない指定があります'
text_guide_alone='guide に、ファイルの名前は要りません'
text_no_output='{1} では --output を使えません'
text_local_db_alone='--local-db は --db と一緒に使ってください'
text_docker_failed='コンテナを動かせませんでした(docker の終了コード {1})'
text_no_port='--port にはポート番号が必要です'
text_no_database='--database には DB の種類が必要です'
text_bad_port='ポート番号が正しくありません: {1}'
text_ends_with_newline='名前の終わりに改行のあるフォルダは使えません: {1}'
text_folder_denied='フォルダを開けません: {1}'
text_no_link_target='リンクの先のファイルがありません: {1}'
text_link_target_name='リンクの先のファイルの名前も .kasasagi.json で終わるようにしてください: {1}'
text_opens_link_target='リンクの先のファイルを開きます: {1}'
text_no_root='/ は、コンテナに渡せません。使うフォルダを指定してください'
text_whole_home='ホームのフォルダ全体を、コンテナに渡します。範囲を絞るには、使うフォルダを指定してください'
text_ports_used='ポート {1} から {2} まで、すべて使われています。--port で、空いている番号を指定してください'
text_port_used='ポート {1} は使われています。--port で変えてください'
text_ssh='SSH でつないでいるときは、接続元の PC で先に ssh -L {1}:127.0.0.1:{1} <接続先> を実行します'
text_port_taken='ポート {1} はほかで使われたので、{2} でやり直します'

text_usage='使い方: ./kasasagi [<ファイル.kasasagi.json か、フォルダ> …] [オプション]

  いくつでも渡せる。省くと、今いるフォルダを使う。開けるのは、渡したフォルダの中のモデルだけ
  ファイルがなければ、空のモデルから始める(保存したときに作る)

  --database <種類>  新しいモデルの DB(postgresql、mysql、mariadb、sqlite、bigquery)。省くと画面で選ぶ
  --port <番号>      使うポート。省くと、5178 から順に、空いている番号を使う
  --no-open          ブラウザを自動で開かない
  --local-db         localhost の DB から取り込めるようにする(Linux だけ)
  --lang <言語>      端末に出す文の言語(ja、en)。省くと、環境変数の KASASAGI_LANG、LC_ALL、LC_MESSAGES、LANG で決める
  -h, --help         この説明

画面を開かずに使うコマンド:
  ./kasasagi check <ファイル>      設計の誤りを調べる
  ./kasasagi format <ファイル>     ファイルを、保存したときと同じ形に整える(書き換える)
  ./kasasagi show <ファイル>       一覧か、選んだテーブルとビューの中身を出す
  ./kasasagi import <ファイル> …   DB から、新しいモデルのファイルを作る
  ./kasasagi ddl <ファイル>        DDL を出す
  ./kasasagi compare <ファイル> …  DB や別のファイルと比べる
  ./kasasagi alter <ファイル> …    DB をモデルに合わせる SQL を出す(DB には流さない)
  ./kasasagi guide                 モデルのファイルを直接編集する AI エージェントなどに、手引きを出す
  くわしくは ./kasasagi compare --help'

text_command_usage='使い方:
  ./kasasagi check   <モデル> [--strict] [--format text|json]
  ./kasasagi format  <モデル> [--check] [--format text|json]
  ./kasasagi show    <モデル> [--table <名前>] [--around <段数>] [--format text|json]
  ./kasasagi import  <新しいモデル> --database <種類> --db [--schema <名前>] [--local-db] [--format text|json]
  ./kasasagi import  <新しいモデル> --database <種類> --from <DB のファイルか、DB から書き出したファイル>
  ./kasasagi ddl     <モデル> [--output <ファイル>]
  ./kasasagi compare <モデル> --db [--schema <名前>] [--local-db]
  ./kasasagi compare <モデル> --with <別の .kasasagi.json か、DB から書き出したファイル>
  ./kasasagi alter   <モデル> --db [--schema <名前>] [--local-db] [--output <ファイル>]
  ./kasasagi guide

check
  --strict                    注意だけのときも 1 で終わる
format
  モデルのファイルを、画面で保存したときと同じ形に書き換える
  --check                     書き換えずに調べる。整っていなければ 1 で終わる
show
  テーブルとビューの一覧を出す。ファイルは書き換えない
  --table <名前>              その中身を、ファイルに書かれている形で出す(繰り返し可)
  --around <段数>             外部キーとビューの参照を、その段数までたどって、つながるものも出す(既定は 0)
import
  DB の定義から、新しいモデルのファイルを作る。同じ名前のファイルがあれば、何も書かない。DB には何も書かない
  --database <種類>           postgresql、mysql、mariadb、sqlite、bigquery
  --db、--schema、--local-db  compare と同じ。--schema の既定は public
  --from <ファイル>           DB に接続せずに、ファイルから読む(sqlite、mysql、mariadb、bigquery)
compare
  --db                        環境変数(PGHOST、MYSQL_HOST など)で指定した DB と比べる。DB には何も書かない
  --schema <名前>             比べるスキーマ(PostgreSQL だけ。既定はモデルのスキーマ)
  --local-db                  localhost の DB と比べる(Linux だけ)
  --rename <名前>=<名前>     モデルと相手の名前の組を、改名として扱う(繰り返し可)
  --ignore description|order  論理名とコメント、カラムの順番の違いを見ない(繰り返し可)
  --reviewed <ファイル>       確認済みの記録(既定は、モデルの隣の <名前>.kasasagi-reviewed.json)
  --accept <id>               その違いを、確認済みの記録に足す(繰り返し可)
  --format text|json|markdown
alter(PostgreSQL だけ)
  DB をモデルに合わせる SQL を出す。DB には何も書かない。安全な変更と、指定した変更だけを SQL にし、ほかは理由を書く
  --db、--schema、--local-db  compare と同じ
  --rename <名前>=<名前>     モデルと DB の名前の組を、改名の SQL にする(繰り返し可)
  --include <id>              データを失うか、失敗しうる変更を、SQL に含める(繰り返し可。id は要約に出る)
  --output <ファイル>         SQL をファイルに書く
  --format text|json          json は、SQL と理由を JSON で標準出力に出す
  --no-transaction            BEGIN と COMMIT を書かない(移行のツールが、自分で囲むとき)
guide
  AI エージェントなどがモデルのファイルを直接編集するときの、手引きを出す。編集する前に読む。モデルのファイルは要らない
どのコマンドでも
  --lang <言語>               出す文の言語(ja、en)。省くと、環境変数の KASASAGI_LANG、LC_ALL、LC_MESSAGES、LANG で決める

終了コード
  0 違いなし   1 違いがある(check、ddl、alter では設計のエラー、format --check では整っていない)   2 実行できなかった   3 要確認だけ
  import では、0 はすべてをモデルにした、3 は作ったが、図にできない定義か、見えていないものがある
  alter では、0 は違いのすべてを SQL にした、3 は SQL に含めていない違いが残る'
