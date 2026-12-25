# 保存形式

モデルは、拡張子 `.kasasagi.json` の JSON ファイルに保存されます。1 つのモデルが 1 つのファイルになります。文字コードは UTF-8 です。

他のツールで読み書きするときは、[JSON Schema](../schema/kasasagi.schema.json) を使えます。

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
| `format`、`formatVersion` | 形式の名前と版です。`database` が `"postgresql"` なら `1`、ほかの DB なら `2` です |
| `name` | モデルの名前 |
| `database` | DB の種類。`"postgresql"`、`"mysql"`、`"mariadb"`、`"sqlite"`、`"bigquery"` のいずれかです |
| `schema` | PostgreSQL ではスキーマ名です。MySQL と MariaDB ではデータベース名で、省けます。BigQuery ではデータセット名で、省けます。SQLite では書きません |
| `domains` | 型ドメイン。名前と、元になる型 |
| `tables` | テーブル。カラム、主キー、ユニーク制約、インデックスを含みます |
| `relations` | 外部キー。親と子のテーブル、カラムの対応、子の件数、削除と更新のときの動作 |
| `layout` | 図の上での位置 |

- カラムには、`type`(その DB の型)と `domain`(型ドメインの名前)のどちらか一方を書きます。
- `childCardinality` は、親 1 件に対する子の件数です。`0..1`、`1`、`0..n`、`1..n` のいずれかです。
- `identity` は、自動採番の種類です。PostgreSQL と BigQuery では `always` か `byDefault`、ほかの DB では `byDefault` を書きます。
- BigQuery のテーブルには、`partitionBy`(`PARTITION BY` の式)と `clusterBy`(`CLUSTER BY` のカラムの配列)も書けます。
- 決められていない項目があるファイルは、エラーになって開けません。

## 名前による参照

リレーションや配置は、テーブルとカラムを物理名で指します。内部の ID がないので、ファイルをそのまま読めます。

このため、テーブル名はファイルの中で、カラム名はテーブルの中で重複できません。画面で名前を変えると、参照している箇所もすべて書き換わります。

## 差分の読みやすさ

git で変更を追いやすいように、いつも決まった形で書き出します。

- **1 カラムが 1 行です。** カラムを変えると、差分はその 1 行になります。末尾に追加したときは、カンマが付くので直前の行も変わります。
- **並び順が決まっています。** テーブル、型ドメイン、リレーション、配置は名前順、カラムは定義した順です。同じ内容なら、いつも同じファイルになります。
- **既定値は書きません。** たとえば `"notNull": false` は省かれます。
- **配置は末尾にあります。** 図の上で動かしただけなら、変わるのは `layout` だけです。
- **保存日時や編集者は書きません。** 内容を変えずに保存しても、差分は出ません。

たとえば、`orders` に備考のカラムを加えて保存すると、差分は次のようになります。

```diff
-        { "name": "ordered_at", "logicalName": "注文日時", "type": "timestamptz", "notNull": true, "default": "now()" }
+        { "name": "ordered_at", "logicalName": "注文日時", "type": "timestamptz", "notNull": true, "default": "now()" },
+        { "name": "note", "logicalName": "備考", "type": "text" }
```

## 版と互換性

`formatVersion` は、そのファイルを読むのに必要な版です。

- 版 `1` は PostgreSQL のモデル、版 `2` はそれ以外の DB のモデルです。PostgreSQL のファイルは、版 `1` だけに対応した kasasagi でも開けます。
- 将来、形式が変わったときは、古い版のファイルを読み込むときに新しい形式へ変換します。ファイルが書き換わるのは、保存したときだけです。
- 使っている kasasagi より新しい版のファイルは、内容を壊さないように、開かずにエラーになります。
