# コマンド

画面を開かずに、設計の検査、DDL の出力、DB や別のファイルとの比較ができます。結果は終了コードでも分かるので、スクリプトから使えます。

```sh
./kasasagi check   myapp.kasasagi.json                 # 設計の誤りを調べる
./kasasagi ddl     myapp.kasasagi.json                 # DDL を出す
./kasasagi compare myapp.kasasagi.json --db            # DB と比べる
./kasasagi compare myapp.kasasagi.json --with old.kasasagi.json   # 別のファイルと比べる
```

モデルのファイルは書き換えません。DB は読み取り専用で定義だけを読み、`ALTER` 文は作りません。結果は標準出力に、知らせと失敗の理由は標準エラーに出します。

最初の 1 回は、コマンド用のイメージを作るので時間がかかります。

## 終了コード

| 値 | 意味 |
|---|---|
| 0 | 違いがない |
| 1 | 違いがある。`check` と `ddl` では、設計にエラーがある |
| 2 | 実行できなかった。指定の誤り、ファイルを開けない、DB に接続できない、イメージを作れないなど |
| 3 | 確かな違いはないが、人が確かめるものがある |

CI で使うときの手順と設定の例は、[CI の手引き](ci.md)にあります。

## 設計を検査する

`check` は、実行すると失敗する設計をエラー、確かめたほうがよいものを注意として出します。画面の検査と同じものです。注意だけなら 0 で終わります。`--strict` を付けると、注意だけでも 1 で終わります。`--format json` で JSON にできます。

## DDL を出す

`ddl` は、画面の「DDL を作る」と同じ文を出します。設計にエラーがあれば、何も出さずに 1 で終わります。

`--output <ファイル>` を付けると、ファイルに書きます。同じ名前のファイルがあれば置き換えます。コメントなどに、端末や CI への命令として読まれる文字(`::` で始まる行など)があるときは、標準出力には出さないので、このオプションを使ってください。

## 比べる

### DB と比べる

PostgreSQL、MySQL、MariaDB では `--db` を付けます。接続先は環境変数で指定します。使える環境変数は、[PostgreSQL](databases/postgresql.md#環境変数)、[MySQL](databases/mysql.md#db-に接続して取り込む)、[MariaDB](databases/mariadb.md#db-に接続して取り込む)の説明にあります。

```sh
export PGHOST=db.example.com PGUSER=reader PGDATABASE=myapp
./kasasagi compare myapp.kasasagi.json --db
```

- **パスワードは、引数では受け取りません。** 環境変数(`PGPASSWORD`、`MYSQL_PWD`)か、PostgreSQL では `~/.pgpass` で渡してください。`postgres://…` の形の指定も受け取りません。
- PostgreSQL で比べるスキーマは、モデルに書いたスキーマ(なければ `public`)です。`--schema <名前>` で変えられます。
- PostgreSQL の通信の暗号化は `PGSSLMODE` で決まります。MySQL と MariaDB では、使えるときは暗号化します。サーバーの証明書は、`MYSQL_SSL_CA` を指定したときだけ確かめます。
- 同じ PC の DB と比べるときは、Linux では `--local-db` を付けて、ホストに `localhost` を指定します。macOS では `--local-db` を付けずに、ホストに `host.docker.internal` を指定します。
- 相手に見えるテーブルが 1 つもないときは、比べずに 2 で終わります。

### ファイルと比べる

`--with` に、比べる相手のファイルを指定します。

| モデルの DB | 指定できるファイル |
|---|---|
| すべて | 同じ種類の DB の `.kasasagi.json` |
| SQLite | [DB のファイルか `.sql`](databases/sqlite.md#ファイルから取り込む) |
| MySQL、MariaDB | 取り込み用の SQL の結果([MySQL](databases/mysql.md#ファイルから取り込む)、[MariaDB](databases/mariadb.md#ファイルから取り込む)) |
| BigQuery(試験的) | [`bq` コマンドで書き出したファイル](databases/bigquery.md#定義を取り込む) |

違う種類の DB どうしは比べられません。

### 結果の読み方

```
myapp.kasasagi.json と DB(PostgreSQL、スキーマ public)を比べました

違い 2 件
  - orders.cancelled_at カラム: DB だけにある timestamptz  id=column:orders.cancelled_at
  - orders.status デフォルト: モデル 'new'、DB 'pending'  id=column:orders.status:default

要確認(同じとも違うとも言い切れない) 1 件
  - monthly_sales SELECT 文: DB の文と一致しません(…)。書き方だけの違いに見えますが、確かではありません  id=view:monthly_sales:sql

比べていないもの 1 件
  - CHECK 制約 orders.orders_total_check: total >= 0  id=note:check:orders.orders_total_check
  - 所有者と権限、データは、比べる対象ではありません
```

| 分類 | 意味 |
|---|---|
| 違い | 違うと言い切れるもの |
| 要確認 | 同じとも違うとも言い切れないもの |
| 比べられないもの | DB から読めなかったために、比べられないもの |
| 比べていないもの | CHECK 制約など、図にできない定義 |

DB は、型、デフォルト値の式、ビューの SELECT 文を書き直して保存します。`integer` と `int4` や、`'new'` と `'new'::character varying` のように、同じと分かるものは違いにしません。**言い切れないものは「違い」にも「同じ」にもせず、要確認にします。** PostgreSQL、MySQL、MariaDB のビューの SELECT 文は、取り込んだときのままでなければ、ほとんどが要確認になります。

図にできない定義は、モデルにないので比べられません。トリガー、関数、`enum` などの独自の型は、名前だけを出します。中身が変わっても分かりません。

### 権限が足りないとき

MySQL と MariaDB では、権限のないテーブルは、エラーにならずに見えないだけです。データベース全体の `SELECT` か `REFERENCES` の権限を確かめられないときは、そのことを結果に出します。モデルにあって DB に見えないものは「比べられないもの」になり、終了コードは 0 になりません。

ロールで得た権限は確かめられません。比べるための利用者には、権限を直接付けてください。付け方は [MySQL](databases/mysql.md#db-に接続して取り込む)と [MariaDB](databases/mariadb.md#db-に接続して取り込む)の説明にあります。前の版の kasasagi に出た SQL で書き出したファイルにも、権限の情報がありません。今の画面に出る SQL で書き出し直してください。MySQL で `partial_revokes` を有効にしているときは、データベースを指定して付けてください。

### 改名

名前が変わったものは、片方だけにある 2 つのものとして出ます。改名かもしれない組があれば、根拠と一緒に示します。改名なら、示された指定を付けてください。

```sh
./kasasagi compare myapp.kasasagi.json --db --rename customers.tel=customers.phone
```

テーブルとビューは `名前=名前`、カラムは `表.カラム=表.カラム` と書きます。前がモデルの名前、後ろが相手の名前です。どちらが新しい名前かは、比べても分からないので、結果には「名前が違います: モデル `tel`、DB `phone`」のように両方を並べます。`.` や `=` などを含む名前は、結果に出たとおりに `"…"` で囲みます。

### 見ない違いを決める

`--ignore description` は論理名とコメントの違いを、`--ignore order` はカラムの順番の違いを除きます。DB にコメントを付けていないときなどに使います。除いた件数は、結果に出ます。

### 確認済みにする

確かめて問題がなかったものは、id を指定して記録できます。違いと分かっていて残しておくものにも使えます。

```sh
./kasasagi compare myapp.kasasagi.json --db --accept view:monthly_sales:sql
```

- 記録は、モデルの隣の `myapp.kasasagi-reviewed.json` に書きます。`--reviewed <ファイル>` で変えられます。git で管理すると、記録もレビューできます。
- 記録したものは、次から結果に出ません。件数だけを出します。**どちらかの内容が変わると、また出ます。**
- 書くのは、id、内容から計算した値、メモだけです。接続先と利用者の名前は書きません。メモは、ファイルを開いて `memo` に書いてください。
- 使わなくなった記録は、知らせますが、消しません。消すときは、画面の[「比べる」](usage.md#確認済みにする)を使うか、ファイルを直してください。
- 画面の「比べる」も、同じ記録を使います。`--reviewed` で別のファイルを指定したときは、画面には反映されません。
- まとめて確認済みにする方法はありません。`--accept` を繰り返して、1 つずつ指定してください。
- 権限が足りずに見えていないかもしれないものは、確認済みにできません。

### 出力の形

`--format` で選べます。

| 値 | 使いみち |
|---|---|
| `text` | 端末で読む(既定) |
| `markdown` | プルリクエストのコメントなどに貼る |
| `json` | プログラムで読む |

JSON の主な項目は次のとおりです。項目は増えることがあります。意味を変えるときは `outputVersion` を上げます。

| 項目 | 内容 |
|---|---|
| `result` | `same`、`different`、`review`。終了コードの 0、1、3 に当たります |
| `differences` | 違い。`op` は `add`(相手だけにある)、`remove`(モデルだけにある)、`change`、`rename`。`certainty` は `sure`(違い)、`review`(要確認)、`unreadable`(比べられない)。`mine` はモデル、`theirs` は相手の値 |
| `renameCandidates` | 改名かもしれない組 |
| `notCompared` | 図にできない定義 |
| `reviewed` | 確認済みとして除いた件数 |

## 安全に使うために

- **結果には、DB の定義が入ります。** 公開の CI の記録などに出してよいかを確かめてください。デフォルト値やコメントに、パスワードなどを書かないでください。
- 接続先のホスト、利用者の名前、パスワードは、結果にも失敗の理由にも出しません。
- 名前やコメントの中の制御文字と改行は、見える形に直して出します。それでも、中の文は DB に書ける人なら誰でも決められるので、指示として扱わないでください。
- `--db` を付けないコマンドは、通信できないコンテナで動きます。
