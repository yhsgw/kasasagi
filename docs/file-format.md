# 保存形式

[English](en/file-format.md) | **日本語**

モデルは、拡張子 `.kasasagi.json` の JSON ファイルに保存されます。1 つのモデルが 1 つのファイルになります。文字コードは UTF-8 です。

他のツールで読み書きするときは、[JSON Schema](../schema/kasasagi.schema.json) を使えます。説明が英語のものは、[kasasagi.en.schema.json](../schema/kasasagi.en.schema.json) です。

## 例

[examples/shop.kasasagi.json](../examples/shop.kasasagi.json) の内容です。

```json
{
  "format": "kasasagi",
  "formatVersion": 1,
  "name": "shop",
  "database": "postgresql",
  "schema": "public",
  "domains": [
    { "name": "金額", "type": "numeric(12,0)" }
  ],
  "tables": [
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
    {
      "name": "orders",
      "logicalName": "注文",
      "columns": [
        { "name": "id", "logicalName": "注文ID", "type": "bigint", "notNull": true, "identity": "always" },
        { "name": "customer_id", "logicalName": "顧客ID", "type": "bigint", "notNull": true },
        { "name": "total", "logicalName": "合計金額", "domain": "金額", "notNull": true, "default": "0" },
        { "name": "ordered_at", "logicalName": "注文日時", "type": "timestamptz", "notNull": true, "default": "now()" }
      ],
      "primaryKey": { "columns": ["id"] },
      "indexes": [
        { "name": "orders_customer_id_idx", "columns": [{ "name": "customer_id" }, { "name": "ordered_at", "order": "desc" }] }
      ]
    }
  ],
  "relations": [
    {
      "name": "orders_customer_id_fkey",
      "parent": { "table": "customers", "columns": ["id"] },
      "child": { "table": "orders", "columns": ["customer_id"] },
      "childCardinality": "0..n",
      "onDelete": "restrict"
    }
  ],
  "layout": {
    "customers": { "x": 80, "y": 80 },
    "orders": { "x": 420, "y": 80 }
  }
}
```

## 項目

| 項目 | 内容 |
|---|---|
| `format`、`formatVersion` | 形式の名前と版です。ビューがあれば `3` です。なければ、`database` が `"postgresql"` のとき `1`、ほかの DB のとき `2` です |
| `name` | モデルの名前 |
| `database` | DB の種類。`"postgresql"`、`"mysql"`、`"mariadb"`、`"sqlite"`、`"bigquery"` のいずれかです |
| `schema` | PostgreSQL ではスキーマ名です。MySQL と MariaDB ではデータベース名で、省けます。BigQuery ではデータセット名で、省けます。SQLite では書きません |
| `domains` | 型ドメイン。名前と、元になる型 |
| `tables` | テーブル。カラム、主キー、ユニーク制約、インデックスを含みます |
| `views` | ビュー。SELECT 文、カラム、DB ごとの指定を含みます。なければ書きません |
| `relations` | 外部キー。親と子のテーブル、カラムの対応、子の件数、削除と更新のときの動作 |
| `layout` | 図の上での位置 |

- カラムには、`type`(その DB の型)と `domain`(型ドメインの名前)のどちらか一方を書きます。
- `childCardinality` は、親 1 件に対する子の件数です。`0..1`、`1`、`0..n`、`1..n` のいずれかです。
- `identity` は、自動採番の種類です。PostgreSQL と BigQuery では `always` か `byDefault`、ほかの DB では `byDefault` を書きます。
- BigQuery のテーブルには、`partitionBy`(`PARTITION BY` の式)と `clusterBy`(`CLUSTER BY` のカラムの配列)も書けます。
- ビューの `materialized` が `true` なら、マテリアライズドビューです。PostgreSQL と BigQuery で書けます。
- 決められていない項目があるファイルは、エラーになって開けません。

### ビュー

```json
"views": [
  {
    "name": "active_customers",
    "logicalName": "有効な顧客",
    "sql": [
      "SELECT id, email",
      "FROM customers",
      "WHERE left_at IS NULL"
    ],
    "columns": [
      { "name": "id", "logicalName": "顧客ID", "type": "bigint" },
      { "name": "email", "logicalName": "メールアドレス", "type": "text" }
    ],
    "security": "invoker"
  }
]
```

- `sql` は SELECT 文です。1 行を 1 つの要素にするので、1 行を直したときの差分も 1 行になります。
- `columns` は、SELECT 文が出力するカラムを、同じ順に書いたものです。`type` は図に表示するためのもので、DDL には出力しません。
- 元になるテーブルは書きません。開くたびに、SELECT 文から求めます。
- 名前は、テーブルとも重複できません。

使える指定は DB で違います。

| 指定 | 使える DB | 内容 |
|---|---|---|
| `security` | PostgreSQL、MySQL、MariaDB | `"invoker"` なら、使う人の権限で元のテーブルを読みます |
| `checkOption` | PostgreSQL、MySQL、MariaDB | `"local"` か `"cascaded"`。`WITH CHECK OPTION` の種類です |
| `materialized` | PostgreSQL、BigQuery | `true` ならマテリアライズドビュー。上の 2 つとは一緒に書けません |
| `indexes`、`noData` | PostgreSQL | マテリアライズドビューのインデックスと、中身を入れずに作る指定 |
| `partitionBy`、`clusterBy`、`autoRefresh`、`refreshMinutes`、`stalenessMinutes`、`nonIncremental` | BigQuery | マテリアライズドビューのデータの分け方と、更新のしかた |

## 名前による参照

リレーションや配置は、テーブルとカラムを物理名で指します。内部の ID がないので、ファイルをそのまま読めます。

このため、テーブル名はファイルの中で、カラム名はテーブルの中で重複できません。画面で名前を変えると、参照している箇所も書き換わります。ただし、ビューの SELECT 文は書き換わりません。

### 位置を省いたとき

`layout` は、全部でも一部でも省けます。手やツールでテーブルを足すときに、位置を計算する必要はありません。省いたものの位置は、開いたときに決めます。

| ファイルの内容 | 位置の決め方 |
|---|---|
| 1 つも書かれていない | 全体を自動で並べます |
| 一部だけ書かれていない | つながるテーブルやビューの近くの、空いた場所に置きます。つながるものがなければ、図の下に置きます。書かれているものは動かしません |
| 書かれていないものが 50 個を超える | 書かれていないものだけを自動で並べ、図の下にまとめて置きます |

決めた位置は、画面で保存するまでファイルに書きません。`format` コマンドも、位置は足しません。保存する前に、位置の書かれていないものをさらに足すと、次に開いたときの場所が変わることがあります。場所を決めておきたいときは、一度保存してください。

## 差分の読みやすさ

git で変更を追いやすいように、いつも決まった形で書き出します。手やツールで直したファイルは、[`format` コマンド](commands.md#モデルのファイルを整える)で同じ形にできます。

- **1 カラムが 1 行です。** カラムを変えると、差分はその 1 行になります。末尾に追加したときは、カンマが付くので直前の行も変わります。
- **並び順が決まっています。** テーブル、ビュー、型ドメイン、リレーション、配置は名前順、カラムは定義した順です。同じ内容なら、いつも同じファイルになります。
- **既定値は書きません。** たとえば `"notNull": false` は省かれます。
- **配置は末尾にあります。** 図の上で動かしただけなら、変わるのは `layout` だけです。
- **保存日時や編集者は書きません。** 内容を変えずに保存しても、差分は出ません。

たとえば、`orders` に備考のカラムを加えて保存すると、差分は次のようになります。

```diff
-        { "name": "ordered_at", "logicalName": "注文日時", "type": "timestamptz", "notNull": true, "default": "now()" }
+        { "name": "ordered_at", "logicalName": "注文日時", "type": "timestamptz", "notNull": true, "default": "now()" },
+        { "name": "note", "logicalName": "備考", "type": "text" }
```

## 読めないファイル

次の 2 つは、JSON として読めても、そのまま読むと内容の一部が黙って消えます。このため、画面でもコマンドでも、読めないファイルとして断ります。画面では開けず、コマンドは 2 で終わります。ファイルは変えません。

- **1 つの `{ }` の中に、同じ項目が 2 回以上あるもの。** どちらを使うか決められないためです。同じ値でも断ります。残すほうを決めて、もう一方を消してください。別々の `{ }` にある同じ項目(テーブルごとの `name` など)は、重複ではありません。
- **UTF-8 ではない文字があるもの。** そのまま読むと、元の文字に戻せなくなります。元の文字コードで開いてから、UTF-8 で保存し直してください。先頭の BOM は、あっても読めます。

どちらも、場所を行と桁で知らせます。ほかの理由は、[誤りの符号](issue-codes.md#読めないファイル)にあります。

## モデルの隣のファイル

モデルのほかに、次の 2 つのファイルが隣にできることがあります。どちらも、作ったときだけあり、なくてもモデルは開けます。モデルのファイルを移すか、名前を変えるときは、一緒に同じようにしてください。

| ファイル | 中身 |
|---|---|
| `myapp.kasasagi-reviewed.json` | 比べた結果の[確認済みの記録](usage.md#確認済みにする) |
| `myapp.kasasagi-not-imported.json` | DB から[取り込めなかったものの記録](usage.md#取り込めなかったものの記録) |

取り込めなかったものの記録は、次の形です。

```json
{
  "formatVersion": 1,
  "database": "postgresql",
  "notImported": [
    {
      "id": "note:check:orders.orders_total_check",
      "code": "check",
      "name": "orders.orders_total_check",
      "table": "orders",
      "details": [
        "CHECK ((total >= 0))"
      ],
      "handled": true,
      "memo": "migrations/0012.sql"
    }
  ]
}
```

| 項目 | 内容 |
|---|---|
| `database` | 取り込んだ DB の種類。別の DB の下書きに写したときも、元の種類のまま |
| `id` | 定義を見分ける名前。テーブルの名前を変えても、そのまま。テーブルの名前を変えて空いた名前に、同じ名前の定義を持つテーブルを作ると、あとのものに `#2` のような番号が付く |
| `name` | 取り込んだときの、DB での名前。テーブルの名前を変えても、そのまま |
| `code` | 定義の種類 |
| `table` | 定義の持ち主の、今のモデルでの名前。関数のように、テーブルに付かないものにはない |
| `details` | 定義の文か、種類と値。名前だけが分かるときは、空の配列 |
| `handled` | 対応済みなら `true` |
| `memo` | 自分で書き足すメモ |

手で直すのは、`handled` と `memo`、`details` の中の残したくない値、テーブルの名前を変えたときの `table` にしてください。要らない定義は、1 件ごと消せます。形が違うところや、使っている版が知らない `code` が 1 つでもあると、抜けを見落とさないように、全体を読めないものとして扱います。

## 版と互換性

`formatVersion` は、そのファイルを読むのに必要な版です。

- 版 `1` は PostgreSQL のモデル、版 `2` はそれ以外の DB のモデル、版 `3` はビューのあるモデルです。
- 必要な中で、いちばん古い版で書きます。たとえば、ビューのない PostgreSQL のファイルは、版 `1` だけに対応した kasasagi でも開けます。
- 将来、形式が変わったときは、古い版のファイルを読み込むときに新しい形式へ変換します。ファイルが書き換わるのは、画面で保存したときと、`format` コマンドで整えたときだけです。
- 使っている kasasagi より新しい版のファイルは、内容を壊さないように、開かずにエラーになります。
