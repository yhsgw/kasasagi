# コマンド

[English](en/commands.md) | **日本語**

画面を開かずに、設計の検査、モデルのファイルの整形、モデルの一部だけの表示、DB からのモデルの作成、DDL の出力、DB や別のファイルとの比較、DB をモデルに合わせる SQL の作成ができます。結果は終了コードでも分かるので、スクリプトから使えます。

```sh
kasasagi check   myapp.kasasagi.json                 # 設計の誤りを調べる
kasasagi format  myapp.kasasagi.json                 # ファイルを、保存したときと同じ形に整える(書き換える)
kasasagi show    myapp.kasasagi.json                 # 一覧か、選んだテーブルとビューの中身を出す
kasasagi import  myapp.kasasagi.json --database postgresql --db   # DB から、新しいモデルのファイルを作る
kasasagi ddl     myapp.kasasagi.json                 # DDL を出す
kasasagi compare myapp.kasasagi.json --db            # DB と比べる
kasasagi compare myapp.kasasagi.json --with old.kasasagi.json   # 別のファイルと比べる
kasasagi alter   myapp.kasasagi.json --db            # DB をモデルに合わせる SQL を作る
kasasagi guide                                       # AI エージェント向けの手引きを出す
```

モデルのファイルを書き換えるのは `format` だけ、作るのは `import` だけです。`format` も、`--check` を付ければ書き換えません。`import` は、今あるファイルを上書きしません。DB からは、読み取り専用で定義だけを読みます。**どのコマンドも、DB には何も書きません。** 結果は標準出力に、知らせと失敗の理由は標準エラーに出します。

このページのコマンドは、`npm install -g kasasagi` で[入れた](usage.md#入れる更新する削除する)ときの書き方です。入れずに使うときは `kasasagi` を `npx kasasagi` に、[コンテナで動かす](container.md)ときは `./kasasagi` に読み替えてください。スクリプトの中では、`npx --yes kasasagi@0.4.3` のように版を決めて使うと、入れてよいかを聞かれず、結果も変わりません。

## 終了コード

| 値 | 意味 |
|---|---|
| 0 | 違いがない |
| 1 | 違いがある。`check`、`ddl`、`alter` では、設計にエラーがある。`format --check` では、整っていない |
| 2 | 実行できなかった。指定の誤り、ファイルを開けない、DB に接続できない、対応していない Node.js など |
| 3 | 確かな違いはないが、人が確かめるものがある |

`alter` と `import` の 0 と 3 は、少し意味が違います。[alter の終了コード](#alter-の終了コード)と[作った結果](#作った結果)を見てください。

CI で使うときの手順と設定の例は、[CI の手引き](ci.md)にあります。

### 文は版によって変わります

画面やコマンドに出る文は、版によって変わることがあります。JSON でも、`message`、`action`、`reason`、`detail` などの文は、人が読むためのものです。プログラムでは、終了コードと、`result`、`risk`、`severity`、`code`、`pointer`、`id` を使ってください。

### 文の言語

文は、日本語と英語で出せます。`--lang ja` か `--lang en` で選びます。コマンドの名前の後ろに書いてください。前に書くと、コマンドの名前が、開くフォルダの名前として扱われます。

```sh
kasasagi check --lang ja myapp.kasasagi.json
```

`--lang` を省くと、次のうち、日本語か英語を指定している最初のもので決まります。

1. 環境変数 `KASASAGI_LANG`
2. ターミナルの言語の設定。`LC_ALL`、`LC_MESSAGES`、`LANG` のうち、空でない最初のもの

どれも指定していなければ、英語になります。たとえば、言語が設定されていないことの多い CI と、`LC_ALL=C` のとき(`LANG` が日本語でも)は、英語です。CI では、`KASASAGI_LANG` で指定してください。

言語で変わるのは、人が読む文だけです。終了コード、JSON の中のプログラムで使う値、DDL は、どの言語でも同じです。`alter` の SQL は、コメントだけが変わります。

## 設計を検査する

`check` は、実行すると失敗する設計をエラー、確かめたほうがよいものを注意として出します。画面の検査と同じものです。注意だけなら 0 で終わります。`--strict` を付けると、注意だけでも 1 で終わります。`--format json` で JSON にできます。

モデルの隣に[取り込めなかったものの記録](usage.md#取り込めなかったものの記録)があり、対応済みでないものが残っていれば、最後に件数を出します。終了コードは、`--strict` を付けても変わりません。記録を読めないときは、標準エラーで知らせます。

### 誤りと注意の JSON

モデルを読めたかどうかで、`result` が変わります。**成功したかどうかは、標準出力が空かどうかではなく、終了コードで見てください。**

| `result` | 意味 | 終了コード |
|---|---|---|
| `ok` | 誤りも注意もない | 0 |
| `warning` | 注意だけがある | 0。`--strict` なら 1 |
| `error` | 設計にエラーがある | 1 |
| `invalid` | モデルのファイルを読めない。JSON の誤り、同じ項目の重複、ないカラムへの参照など | 2 |

`invalid` は、`compare`、`alter`、`format`、`show` でも、`--format json` を付けたときに同じ形で出ます。`file` は、読めなかったファイルの名前です。`compare --with` の相手のファイルなら、相手の名前になります。

```json
{
  "outputVersion": 1,
  "result": "invalid",
  "file": "shop.kasasagi.json",
  "issues": [
    {
      "severity": "error",
      "code": "unknownColumn",
      "at": {
        "relation": "orders_customer_id_fkey",
        "table": "orders",
        "column": "cust_id"
      },
      "pointer": "/relations/0/child/columns/0",
      "message": "…"
    }
  ]
}
```

`issues` の 1 件ずつの項目は、次のとおりです。項目は増えることがあります。

| 項目 | 内容 |
|---|---|
| `severity` | `error` か `warning` |
| `code` | 誤りの種類。[一覧](issue-codes.md)があります。`code` は増えることがあります |
| `at` | 場所の名前。`table`、`view`、`column`、`relation`、`unique`、`index`、`domain` のうち、当てはまるもの。スキーマの名前のように、当てはまるものがなければ、項目ごと省きます |
| `pointer` | ファイルの中の場所。[JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901) の形で、名前の中の `~` は `~0`、`/` は `~1` と書きます。空の文字列は、ファイル全体です。必要な項目がないときは、それを書くところを指します |
| `line`、`column` | ファイルの中の行と桁。JSON として読めないとき(`notJson`)、UTF-8 ではない文字があるとき(`notUtf8`)、同じ項目が 2 回以上あるとき(`duplicateProperty`)だけに付きます。初めの 2 つには、`at` と `pointer` は付きません |
| `allowed` | そこで使える項目の名前の配列。知らない項目があるとき(`unknownProperty`)だけに付きます。DB の種類と、普通のビューかマテリアライズドビューかで変わります。`database` が書かれていないときは、決められないので付きません |
| `table` | 設計の誤りと注意で、テーブルかビューの名前 |
| `message` | 人が読む文。言語と版によって変わります |

`check` では、モデルの隣に取り込めなかったものの記録があれば、`issues` と並んで `notImported` が付きます。記録がないときと、読めないときは付きません。

| `notImported` の項目 | 内容 |
|---|---|
| `file` | 記録のファイルの名前 |
| `open` | 対応済みでない定義の数。モデルにないテーブルのものも数えます |
| `handled` | 対応済みの定義の数 |
| `unchecked` | [調べていないもの](usage.md#権限が足りないとき)の数。DB にあるかどうか分からないので、`open` には数えません。あるときだけ付きます |

- 名前は、直す前のファイルでは重複していることがあります。場所を 1 つに決めるには、`at` ではなく `pointer` を使ってください。
- `line` と `column` は 1 から数えます。`column` は、行の初めからの文字の数です。1 文字は Unicode の符号位置 1 つで、タブ、日本語、1 つの符号位置でできた絵文字は、どれも 1 文字です。改行は LF、CRLF、CR のどれでもよく、ファイルの先頭の BOM は数えません。
- `duplicateProperty` では、`pointer` は 1 つ目と 2 つ目を区別できません。2 つ目以降の場所は、`line` と `column` で分かります。外側の項目も重複しているときは、`at` と `pointer` は付きません。
- JSON か UTF-8 として読めないファイルと、kasasagi のモデルではない JSON では、ファイルの中身を出しません。別のファイルを間違えて渡しても、中身が CI の記録に残らないようにするためです。
- `compare --with` の相手を、JSON として読めない、またはモデルではないと知らせるのは、名前が `.kasasagi.json` で終わるファイルだけです。
- ほかの理由で 2 になったとき(指定の誤り、ファイルがない、書き込めない、DB に接続できないなど)は、標準出力には何も出しません。理由は標準エラーに出ます。

## モデルのファイルを整える

`format` は、モデルのファイルを、[画面で保存したときと同じ形](file-format.md#差分の読みやすさ)に書き換えます。手やツールで直したファイルを先に整えておくと、次に画面で保存したときに、関係のない差分が出ません。

```sh
kasasagi format myapp.kasasagi.json           # 書き換える
kasasagi format myapp.kasasagi.json --check   # 書き換えずに、整っているかを調べる
```

`--check` は、整っていなければ 1 で終わります。CI で、整え忘れを見つけるときに使えます。

変わるのは、並び順、改行と空白、省ける既定値などの書き方だけです。**内容で変わるのは `formatVersion` だけです。** DB の種類とビューの有無から決まる値と違えば直し、直したことを知らせます。整数でないものと、使っている kasasagi より新しい版は直しません。

- すでに整っているファイルには書き込みません。更新日時も変わりません。
- 途中で失敗しても、元のファイルが残ります。読んだあとにほかで変更されていたら、書き換えずに 2 で終わります。
- リンクを渡すと、先のファイルを書き換えます。先のファイルの名前も `.kasasagi.json` で終わっている必要があります。
- ファイルを読み取り専用にしていても、フォルダに書き込めれば書き換えます。画面の保存と同じです。権限は変わりません。

### 書き換えないファイル

次のファイルは、書き換えずに 2 で終わります。`--check` でも同じです。

- **読めないモデル。** `check` が `invalid` と知らせるものです。`formatVersion` の値が合わないだけのものは除きます。[同じ項目が 2 回以上あるファイルと、UTF-8 ではない文字があるファイル](file-format.md#読めないファイル)も、読めないモデルです。
- **`layout` に、ないテーブルの位置が残っているもの。** これも、`check` が `invalid` と知らせます。テーブルを改名したあとの直し忘れなら、整えると位置が失われるためです。改名した名前に直すか、消してください。

反対に、`layout` に位置のないテーブルがあっても、`format` は足しません。画面では、開いたときに[位置を決め](file-format.md#位置を省いたとき)、保存するとファイルに書きます。そのため、位置の欠けたファイルでは、`format` の結果と画面で保存した結果が、`layout` の分だけ違います。

### 整えた結果の JSON

コマンドの `format` と、出力の形を選ぶ `--format` は別のものです。`kasasagi format myapp.kasasagi.json --format json` のように、両方を使えます。

```json
{
  "outputVersion": 1,
  "result": "changed",
  "file": "myapp.kasasagi.json",
  "formatVersion": {
    "from": 1,
    "to": 3
  }
}
```

| `result` | 意味 | 終了コード |
|---|---|---|
| `unchanged` | すでに整っている | 0 |
| `changed` | 書き換えた | 0 |
| `wouldChange` | 整っていない。`--check` のときだけ | 1 |
| `invalid` | 上に書いた、書き換えないファイル。形は[誤りと注意の JSON](#誤りと注意の-json) と同じです | 2 |

`formatVersion` は、値を直したとき(`wouldChange` では、直すことになるとき)だけ付きます。

## モデルの一部だけを読む

`show` は、モデルのファイルの、見たいところだけを出します。テーブルの多いモデルを、AI エージェントやスクリプトに少しずつ読ませるときに使えます。ファイルは書き換えません。

```sh
kasasagi show myapp.kasasagi.json                             # テーブルとビューの一覧
kasasagi show myapp.kasasagi.json --table orders              # orders の中身
kasasagi show myapp.kasasagi.json --table orders --around 1   # orders と、直接つながるもの
```

`--table` を付けないと、一覧を出します。1 行に、名前、論理名(あれば)、カラムの数が並びます。コメントは出しません。

`--table` には、テーブルかビューの名前を書きます。繰り返せます。`--around` は、外部キーとビューの参照をたどる段数です。親と子、読むものと読まれるものの、どちらの向きにもたどります。0 以上の整数で、省くと 0 です。

```
# shop.kasasagi.json: PostgreSQL、スキーマ "public"
# 出すもの: "customers"
# 「#」で始まる行は kasasagi の知らせ、空白で始まる行はファイルの中身です
# テーブル 1 件
    {
      "name": "customers",
      "logicalName": "顧客",
      "columns": [
        { "name": "id", "logicalName": "顧客ID", "type": "bigint", "notNull": true, "identity": "always" },
        { "name": "email", "logicalName": "メールアドレス", "type": "text", "notNull": true }
      ],
      "primaryKey": { "columns": ["id"] },
      "uniques": [
        { "name": "customers_email_key", "columns": ["email"] }
      ]
    },
# ここに出していないものとつながるリレーション 1 件(子 → 親)
# - "orders_customer_id_fkey": "orders" → "customers"
# 省いたもの: 型ドメイン 1 件、テーブル 1 件、リレーション 1 件、図の位置(layout)
```

- `#` で始まる行は kasasagi の知らせ、空白で始まる行はモデルの中身です。中身が `#` で始まることはありません。
- **中身は、ファイルにあるとおりの行です。** 見えた行をそのまま探して、書き換えられます。
- ただし、[整っていない](#モデルのファイルを整える)ファイルでは、整えたときの行を出し、そのことを知らせます。先に `format` で整えておくと、行が同じになります。
- 制御文字や見えない文字などを含む行では、その文字を `\u` で始まる番号で書くので、ファイルの行と違います。そういう行があるときは、行の数を知らせます。JSON として読んだ値は同じです。
- 選んだテーブルが使っている型ドメインと、出したものどうしをつなぐリレーションも出します。
- 出していないものとつながるリレーションとビューの参照は、名前だけを出します。省いたものの数も出します。図の位置(`layout`)は、いつも省きます。
- SELECT 文を読み取れないビューは、何を読むか分からないので、たどれません。あれば、その名前を知らせます。

名前の大文字と小文字は、MySQL、MariaDB、SQLite のモデルでは区別せず、PostgreSQL と BigQuery のモデルでは区別します。ない名前があれば、何も出さずに 2 で終わり、近い名前を標準エラーに 5 つまで出します。

### 一部だけを読んだ結果の JSON

`--format json` を付けると、同じ内容を値で出します。改行や字下げは、ファイルの行とは違います。

| 項目 | 内容 |
|---|---|
| `result` | `ok`。ファイルを読めなければ `invalid` で、形は[誤りと注意の JSON](#誤りと注意の-json) と同じです |
| `database`、`schema` | DB の種類と、スキーマの名前(あれば) |
| `tables`、`views` | 一覧では、`name`、`logicalName`(あれば)、`columns`(カラムの数)。`--table` を付けたときは、[ファイルに書かれている形](file-format.md)の中身 |
| `omitted` | 省いた数。`domains`、`tables`、`views`、`relations`、`layout` |

次の項目は、`--table` を付けたときだけ出します。

| 項目 | 内容 |
|---|---|
| `requested`、`around` | 選んだものの名前と、たどった段数 |
| `formatted` | ファイルが整っているか。`false` なら、`--format json` を付けないときの行が、ファイルと違います |
| `domains`、`relations` | 型ドメインとリレーションの中身 |
| `outside` | 出していないものとのつながり。`relations`(`name`、`child`、`parent`)と `views`(`view`、`source`) |
| `untracedViews` | SELECT 文を読み取れず、何を読むか分からないビューの名前 |

## DB からモデルを作る

`import` は、DB の定義を読んで、新しいモデルのファイルを作ります。中身は、画面の「[DB からの取り込み](usage.md#db-からの取り込み)」と同じです。

```sh
kasasagi import myapp.kasasagi.json --database postgresql --db --schema public   # DB に接続する
kasasagi import myapp.kasasagi.json --database sqlite --from app.db              # ファイルから読む
```

`--database` には、`postgresql`、`mysql`、`mariadb`、`sqlite`、`bigquery` のどれかを指定します。`--db` か `--from` のどちらか 1 つも必要です。

- `--db` は、PostgreSQL、MySQL、MariaDB で使えます。接続先、パスワード、暗号化と証明書の指定は、[`compare --db`](#db-と比べる) と同じです。`--schema` は PostgreSQL だけの指定で、省くと `public` です。**`compare --db` と同じく、指定しないと、PostgreSQL との通信は暗号化せず、MySQL と MariaDB では証明書を確かめません。**
- `--from` は、SQLite の DB のファイルか `.sql`、MySQL、MariaDB、BigQuery から書き出したファイルを 1 つ読みます。作り方は、DB ごとの説明([SQLite](databases/sqlite.md#ファイルから取り込む)、[MySQL](databases/mysql.md#ファイルから取り込む)、[MariaDB](databases/mariadb.md#ファイルから取り込む)、[BigQuery](databases/bigquery.md#定義を取り込む))にあります。BigQuery の複数のテーブルは、1 つのファイルに続けて書き出してください。
- SQLite の DB のファイルの隣に、名前が `-wal` で終わるファイルがあるときは、まだ反映されていない変更を読めません。`.schema` で書き出した `.sql` を使ってください。

**今あるファイルは、上書きしません。** 同じ名前のファイル、フォルダ、リンクか、その名前の[取り込めなかったものの記録](usage.md#取り込めなかったものの記録)があれば、DB に接続する前に 2 で終わります。読んでいる間にできたものも、上書きしません。途中で失敗しても、Ctrl+C で止めても、書きかけのファイルは残しません。作り直すと、図の配置、論理名、型ドメインが消えるため、上書きする指定はありません。DB の変更を今のモデルに入れるには、`compare` で違いを確かめ、画面で[選んで取り入れて](usage.md#選んで取り入れる)ください。

図の位置(`layout`)は書きません。画面で開くと自動で並び、保存するとファイルに書かれます。

### 作った結果

| 終了コード | 意味 |
|---|---|
| 0 | 作った。図にできない定義は見つからなかった |
| 2 | 作らなかった。同じ名前のファイルがある、DB に接続できない、見えるテーブルとビューが 1 つもない、など |
| 3 | 作ったが、人が確かめるものがある。図にできない定義があるか、権限が足りずに見えていないものがあるかもしれない |

3 のときは、`compare` と同じ形で、図にできない定義の一覧を出します。モデルのファイルには入りません。モデルの隣の `myapp.kasasagi-not-imported.json` に書き、`ddl` と `check` で知らせます。**定義の文はそのまま入るので、git に入れる前に、秘密の値がないか確かめてください**([記録の中身](usage.md#取り込めなかったものの記録))。

```
app.sql(SQLite の定義)から myapp.kasasagi.json を作りました: テーブル 2 件、リレーション 1 件

取り込めなかったもの(1 件)
  - CHECK 制約 orders.total: CHECK (total >= 0)  id=note:check:orders.total

この一覧を myapp.kasasagi-not-imported.json に書きました
```

`--format json` を付けると、同じ内容を JSON で出します。2 のときは、標準出力には何も出しません。

```json
{
  "outputVersion": 1,
  "result": "review",
  "file": "myapp.kasasagi.json",
  "source": {
    "kind": "file",
    "database": "sqlite",
    "file": "app.sql"
  },
  "imported": {
    "domains": 0,
    "tables": 2,
    "views": 0,
    "relations": 1
  },
  "notImported": [
    {
      "id": "note:check:orders.total",
      "kind": "check",
      "name": "orders.total",
      "detail": "CHECK (total >= 0)"
    }
  ],
  "information": [],
  "notImportedFile": "myapp.kasasagi-not-imported.json"
}
```

| 項目 | 内容 |
|---|---|
| `result` | `created` なら 0、`review` なら 3 |
| `source` | 読んだもの。`kind` は `database` か `file`。ファイルは名前だけで、場所は出しません。見えていないものがあるかもしれないときは、`partial` が `true` になります |
| `imported` | モデルに入れた数 |
| `notImported` | 図にできない定義。項目は、`compare` の `notCompared` と同じです |
| `information` | 終了コードを変えない知らせ。対応を確かめていない版の DB だったこと、[知らせるだけの定義](usage.md#取り込まれないもの)、調べていないもの |
| `notImportedFile` | 図にできない定義を書いた記録のファイルの名前。書いたときだけ付きます |

## DDL を出す

`ddl` は、画面の「DDL を作る」と同じ文を出します。設計にエラーがあれば、何も出さずに 1 で終わります。

モデルの隣に[取り込めなかったものの記録](usage.md#取り込めなかったものの記録)があれば、DDL に含まれない定義の一覧を、DDL の先頭にコメントで書き、件数を標準エラーに出します。終了コードは 0 のままです。

```sql
-- Model: myapp
-- For SQLite. Generated by kasasagi
--
-- NOT INCLUDED: 1 definition that kasasagi couldn't import. Add it yourself if the new database needs it.
--   CHECK constraint orders.total: CHECK (total >= 0)
```

要るものを足したら、画面の「DDL を作る」で「対応済みにする」を押すと、一覧から外れます。記録を読めないときは、何が抜けているか分からないので、DDL を出さずに 2 で終わります。

`--output <ファイル>` を付けると、ファイルに書きます。同じ名前のファイルがあれば置き換えます。コメントなどに、端末や CI への命令として読まれる文字(`::` で始まる行など)があるときは、標準出力には出さないので、このオプションを使ってください。

## 比べる

### DB と比べる

PostgreSQL、MySQL、MariaDB では `--db` を付けます。接続先は環境変数で指定します。使える環境変数は、[PostgreSQL](databases/postgresql.md#環境変数)、[MySQL](databases/mysql.md#db-に接続して取り込む)、[MariaDB](databases/mariadb.md#db-に接続して取り込む)の説明にあります。

```sh
export PGHOST=db.example.com PGUSER=reader PGDATABASE=myapp
kasasagi compare myapp.kasasagi.json --db
```

- **パスワードは、引数では受け取りません。** 環境変数(`PGPASSWORD`、`MYSQL_PWD`)か、PostgreSQL では `~/.pgpass` で渡してください。`postgres://…` の形の指定も受け取りません。
- PostgreSQL で比べるスキーマは、モデルに書いたスキーマ(なければ `public`)です。`--schema <名前>` で変えられます。
- PostgreSQL との通信は、`PGSSLMODE` か `PGSSLROOTCERT` を指定しないと、**暗号化しません。** `PGSSLROOTCERT` を指定すると、暗号化し、証明書とホスト名を確かめます。専用の認証局を使う DB では CA 証明書のファイルを、公的な認証局を使う DB では `system` を指定してください。`PGSSLMODE` も指定したときは、`PGSSLMODE` に従います。詳しくは [PostgreSQL の説明](databases/postgresql.md#環境変数で暗号化を決める)を見てください。
- MySQL と MariaDB との通信は、いつも暗号化します。暗号化に対応していない DB とは比べられません。**サーバーの証明書は、`MYSQL_SSL_CA` を指定しないと確かめません。** 指定するものは、DB の証明書によって違います。
  - 専用の認証局を使う DB: CA 証明書のファイル
  - 公的な認証局を使う DB: `system`。Node.js が信頼する認証局(ふつうは Node.js に付属の一覧)で確かめます。OS に追加した認証局は使わないので、社内の認証局などは、CA 証明書のファイルで指定してください。
- 同じ PC の DB と比べるときは、ホストに `localhost` を指定します。コンテナで動かしているときは、[別の指定](container.md#localhost-の-db)が要ります。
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
myapp.kasasagi.json と DB(PostgreSQL、スキーマ public) を比べました

違い 2 件
  - orders.cancelled_at カラム: DB だけにある timestamptz  id=column:orders.cancelled_at
  - orders.status デフォルト: モデル 'new'、DB 'pending'::text  id=column:orders.status:default

要確認(同じとも違うとも言い切れない) 1 件
  - monthly_sales SELECT 文: DB の文と一致しません(両方の文は --format json で見られます)  id=view:monthly_sales:sql

比べていないもの 1 件
  - CHECK 制約 orders.orders_total_check: CHECK ((total >= (0)::numeric))  id=note:check:orders.orders_total_check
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
kasasagi compare myapp.kasasagi.json --db --rename customers.tel=customers.phone
```

テーブルとビューは `名前=名前`、カラムは `表.カラム=表.カラム` と書きます。前がモデルの名前、後ろが相手の名前です。どちらが新しい名前かは、比べても分からないので、結果には「名前が違います: モデル `tel`、DB `phone`」のように両方を並べます。`.` や `=` などを含む名前は、結果に出たとおりに `"…"` で囲みます。

### 見ない違いを決める

`--ignore description` は論理名とコメントの違いを、`--ignore order` はカラムの順番の違いを除きます。DB にコメントを付けていないときなどに使います。除いた件数は、結果に出ます。

### 確認済みにする

確かめて問題がなかったものは、id を指定して記録できます。違いと分かっていて残しておくものにも使えます。

```sh
kasasagi compare myapp.kasasagi.json --db --accept view:monthly_sales:sql
```

- 記録は、モデルの隣の `myapp.kasasagi-reviewed.json` に書きます。モデルをリンクで指定したときは、リンクの先のファイルの隣です。`--reviewed <ファイル>` で変えられます。git で管理すると、記録もレビューできます。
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
| `result` | `same`、`different`、`review`。終了コードの 0、1、3 に当たります。モデルを読めないときは `invalid` で、[形が違います](#誤りと注意の-json) |
| `differences` | 違い。`op` は `add`(相手だけにある)、`remove`(モデルだけにある)、`change`、`rename`。`certainty` は `sure`(違い)、`review`(要確認)、`unreadable`(比べられない)。`mine` はモデル、`theirs` は相手の値 |
| `renameCandidates` | 改名かもしれない組 |
| `notCompared` | 図にできない定義 |
| `reviewed` | 確認済みとして除いた件数 |

## DB を変える SQL を作る

`alter` は、DB を読んでモデルと比べ、**DB をモデルに合わせる SQL** を作ります。使えるのは PostgreSQL だけです。接続先は、[`compare`](#db-と比べる)と同じように指定します。

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql
```

SQL は `--output` のファイルに、要約は標準エラーに出ます。`--output` がなければ、SQL を標準出力に出します。**流すのは人です。** 流すまでの手順は、[止めずに、安全に変える手順](safe-changes.md)にあります。

```
DB を、モデル myapp に合わせる SQL を change.sql に書きました。DB には流していません。
```

### SQL にするもの

何も指定しなければ、次の「安全」な変更だけを SQL にします。

- テーブルを足す。キーとインデックス、そこから出る外部キーも含みます
- 空にできるカラムか、定数のデフォルトがあるカラムを足す
- 必須を外す。デフォルトを変える
- 型を広げる。`smallint` → `integer` → `bigint`、`varchar` の長さを増やすか `text` にする、`numeric` の整数の桁を増やす
- 長さに上限のあるカラムに、ユニークでないインデックスを足す

**「安全」は、今のデータに関係なく成功し、データも、CHECK 制約などの図にできない定義も変えない、という意味です。** 止まらない、という意味ではありません。表の全部の行を書き直すものや、書き込みが止まるものには、要約と SQL の両方に `[時間]` を付けて、何が止まるかを書きます。行の数は調べないので、かかる時間は分かりません。

ほかの違いは SQL にせず、名前と理由を、要約と SQL の末尾に書きます。そのうち、[指定すれば SQL にできるもの](#危険な変更を含める)には、要約に、足す指定も書きます。

| 印 | 意味 |
|---|---|
| 失う | データ、制約、インデックスがなくなるか、値が変わりうる。消すもの、狭くする型など |
| 失敗しうる | 今のデータや、使っているものによって失敗しうる。必須にする、今あるテーブルにユニーク制約や外部キーを付けるなど |
| 作れない | 確かな SQL を書けない。ビュー、パーティション、独自の型など |
| 改名かもしれない | 名前だけが違うのか、別のものなのかが分からない |
| 言い切れない | DB から読めないか、同じかどうかを決められない |
| 対象外 | 論理名とコメント、カラムの順番 |

カラムの型は、そのカラムをビュー、生成列、CHECK 制約、ポリシー、部分インデックスなどが使っていれば、指定しなければ、広がる型でも SQL にしません。トリガーは、どのカラムを使うかが分からないので、トリガーのある表の型の変更は、すべて同じ扱いです。

### 改名かもしれないとき

消した側と足した側のどちらも、SQL にしません。取り違えると、データを失うか、同じ意味のカラムが 2 つできるためです。どちらなのかを決めて、要約に出る指定を足してください。

```
  改名かもしれない 2 件
    - customers.phone: カラムを消す。モデルだけにある tel と、名前だけが違うのかもしれません
    - customers.tel: カラムを足す。DB だけにある phone と、名前だけが違うのかもしれません
      どちらかを決めて、指定を足してください。まとめて付けられます
      改名なら --rename customers.tel=customers.phone
      別のものなら --include column:customers.tel --include column:customers.phone(片方だけでもよい)
```

- **改名なら**、`--rename` を足します。`=` の前がモデルの名前、後ろが DB の名前です。向きと書き方は [`compare`](#改名) と同じです。
- **別のものなら**、`--include` を足します。足すほうだけを指定すると、DB のカラムは残ります。

改名は、SQL のいちばん先に流します。ほかの変更は、改名した後の名前で書きます。2 つの名前の入れ替えもできます。`--rename a=b --rename b=a` のように両方を指定すると、仮の名前を通る SQL になります。主キーに名前を付けていなければ、主キーの名前もテーブルに合わせて変えます。

**改名では、前の名前を使うプログラムの SQL と関数が、流した瞬間から失敗します。** ビューは動き続けますが、ビューのカラムの名前は前のままです。トリガーの関数の本文も変わりません。

ビューの改名と、パーティションや継承のあるテーブルのカラムの改名は、SQL にしません。

### 危険な変更を含める

データを失うか、失敗しうる変更は、要約に出る `--include` を足すと SQL に入ります。

```
  失敗しうる 1 件
    - customers.customers_code_key: ユニーク制約を足す。重なる値があると失敗します
        含めるには --include unique:customers.customers_code_key
```

```sh
kasasagi alter myapp.kasasagi.json --db --output change.sql \
  --rename customers.tel=customers.phone \
  --include unique:customers.customers_code_key
```

- **1 つずつ指定します。** まとめて許す指定はありません。
- 要約に出た指定は、そのまま写して使えます。`--rename` を付けると名前が変わるので、改名を先に決めてから、もう一度出した要約を写してください。
- ほかの変更が要るとき(外部キーが使っているキーを消すなど)は、要る指定をすべて並べて書きます。足りなければ、SQL を作らずに、足りない指定を示します。黙って足すことはありません。
- 指定した変更を 1 つでも SQL にできなければ、2 で終わり、SQL を出しません。今の違いにない id、「作れない」もの、権限が足りずに見えないものなどです。
- 指定しなくても入る変更を指定しても、同じ id を 2 回書いても、結果は変わりません。

SQL には、危険の理由と、**流す前に確かめる SELECT 文**をコメントで書きます。

```sql
-- customers.customers_code_key: ユニーク制約を足す
-- [失敗しうる] 重なる値があると失敗します
-- 確かめる(0 件ならよい): 重なっている値の組の数
--   SELECT count(*) FROM (SELECT 1 FROM public.customers WHERE code IS NOT NULL GROUP BY code HAVING count(*) > 1) AS d;
-- [時間] 作り終わるまで、この表は読み書きできません
ALTER TABLE public.customers ADD CONSTRAINT customers_code_key UNIQUE (code);
```

`kasasagi` は、この文を流しません。写して、SQL を流す前に自分で流してください。改名も一緒にするときは、改名する前の名前で書いてあります。

- **0 件なら、今のデータのために失敗することも、値が変わることもありません。** 小数の末尾の 0 が増えるなど、書き方だけの違いは変わったと数えません。
- **ただし、件数で分かるのは値のことだけです。** 型を変えるカラムを CHECK 制約やインデックスなどが使っていると、値に問題がなくても、新しい型に合わずに失敗することがあります。そのときは、SELECT 文の下に `注意:` と、使っているものの名前を書きます。0 件でも、写しの DB で一度流して確かめてください。

  ```sql
  -- 確かめる(0 件でも、下の注意が残ります): 入らない値か、変わる値がある行の数
  --   SELECT …
  -- 注意: CHECK 制約 orders_note_check が、新しい型で使えるかは、件数では確かめられません。使えなければ失敗します。写しの DB で一度流して確かめてください
  ```

- ほかにも、件数では言えないことには `注意:` を付けるか、その件数で分からないことを書きます。文字から日時への変更、`json` から `jsonb` への変更などです。
- 確かめた後に書き込みがあれば、結果は変わります。
- **エラーにならずに値が変わる変更**には、そのことを書きます。小数の丸め、時間帯の読み替え、`json` の重なったキーなどです。成功しても、値は元に戻せません。

消すものと一緒に消える CHECK 制約、インデックス、トリガー、権限なども、名前を書きます。トリガーの関数の本文は調べられないので、消すカラムを使っていないかを確かめてください。使っていると、流した後の書き込みが失敗します。ビューなどが使っていて失敗すると分かっているものは、指定しても SQL にしません。理由に出るものを先に消してください。`CASCADE` は書きません。

外部キーが参照しているキーを作り直すときと、外部キーでつながるカラムの型を変えるときは、必要なら、外部キーをいったん外して付け直します。自動採番を付けるときは、番号を、今ある最大の値の次から始めます。

### 指定

| 指定 | 内容 |
|---|---|
| `--db` | 必ず付けます。ファイルとの違いからは作れません |
| `--schema <名前>` | `compare` と同じです |
| `--rename <モデルの名前>=<DB の名前>` | 改名の SQL にします。カラムは `表.カラム=表.カラム` です。繰り返せます |
| `--include <id>` | 危険な変更を 1 つ、SQL に含めます。繰り返せます |
| `--output <ファイル>` | SQL をファイルに書きます。同じ名前のファイルがあれば置き換えます |
| `--format json` | SQL と理由を、[JSON](#alter-の-json) で標準出力に出します。`--output` と一緒に使うと、SQL はファイルにも書きます |
| `--no-transaction` | `BEGIN` と `COMMIT` を書きません。移行のツールが、自分でトランザクションにするときに付けます。付けずに二重に囲むと、中の `COMMIT` が、ツールの処理を途中で確定します |

コメントなどに、端末や CI への命令として読まれる文字があると、SQL を標準出力に出さずに 2 で終わります。`--output` でファイルに書くか、見えない文字を番号で書く `--format json` を使ってください。

### alter の終了コード

| 値 | 意味 |
|---|---|
| 0 | 違いがないか、違いのすべてを SQL にした |
| 1 | モデルの設計にエラーがあるので、作らなかった |
| 2 | 作れなかった。PostgreSQL のモデルでない、DB に接続できない、見えるテーブルが 1 つもない、指定した変更を SQL にできないなど |
| 3 | SQL に含めていない違いが残る。SQL は作ってあり、0 件のこともある |

`--include` で危険な変更を含めても、残りがなければ 0 です。図にできない定義(CHECK 制約やトリガー)は、件数に入れず、あることを要約に出します。確認済みの記録は使わないので、確認済みにした違いも出ます。

### alter の JSON

`compare` の JSON とは、形が違います。項目を足すことはありますが、意味を変えるときは `outputVersion` を上げます。要約は出しません。

| 項目 | 内容 |
|---|---|
| `result` | `same` は違いなし、`complete` はすべてを SQL にした、`partial` は含めていない違いが残る。モデルを読めないときは `invalid` で、[形が違います](#誤りと注意の-json) |
| `sql` | `--output` で書くものと同じ SQL |
| `included` | SQL にした変更。`risk` は `safe`、`mayFail`(失敗しうる)、`loses`(失う)。安全でないものには、`reason`(理由)、`checks`(確かめる SELECT 文)、`notes`(SQL の `注意:` と同じ、件数では言えないことと、流した後にすること)が付く |
| `omitted` | SQL に含めていない変更。`risk` は上の 2 つと `cannot`、`rename`、`unsure`、`outside`。`include` は、含めるために `--include` で指定する id のすべて。含められないものは空 |
| `renameCandidates` | 改名かもしれない組 |
| `notCompared` | 図にできない定義 |

## AI エージェント向けの手引きを出す

`guide` は、モデルのファイルを直接編集する AI エージェントなどに読ませる手引きを出します。

```sh
kasasagi guide
```

モデルのファイルは要りません。通信せず、ファイルにも書きません。出すのは、使っている版の[モデルを編集するための手引き](agent-guide.md)です。エージェントに読ませる方法と、気をつけることは、[AI エージェントと一緒に使う](agents.md)にあります。

## 安全に使うために

- **結果には、DB の定義が入ります。** 公開の CI の記録などに出してよいかを確かめてください。デフォルト値やコメントに、パスワードなどを書かないでください。
- 接続先のホスト、利用者の名前、パスワードは、結果にも失敗の理由にも出しません。
- 名前やコメントの中の制御文字と改行は、見える形に直して出します。それでも、中の文は DB やモデルのファイルに書ける人なら誰でも決められるので、指示として扱わないでください。結果を AI エージェントに読ませるときも、中の文はデータとして扱わせてください。
- AI エージェントに DB の接続情報を渡したくないときは、`import` と `compare --db` を人が動かし、できたファイルや結果だけを渡してください。
- 通信するのは、`--db` を付けたときだけです。コンテナで動かすと、`--db` を付けないコマンドは、通信そのものができなくなります。
