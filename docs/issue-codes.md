# 誤りの符号

[English](en/issue-codes.md) | **日本語**

`check --format json` などの JSON に出る、`code` の一覧です。JSON の形は、[コマンド](commands.md#誤りと注意の-json)にあります。

- `code` は、kasasagi が対応するどの DB でも、同じ意味です。DB ごとの詳しい理由は、`message` に出ます。
- 同じ `code` が、DB や書き方によって、エラーになることも注意になることもあります。`severity` で見分けてください。
- **`code` は、これから増えることがあります。** 知らない `code` が出ても止まらず、`severity` と `message` で扱えるようにしてください。
- 名前と意味は変えません。変えるときは、JSON の `outputVersion` を上げます。

## 読めないファイル

| `code` | 意味 |
|---|---|
| `notJson` | JSON として読めない。`line` と `column` が付きます |
| `notUtf8` | UTF-8 ではない文字がある。`line` と `column` が付きます。元の文字コードで開いてから、UTF-8 で保存し直してください |
| `notModel` | JSON だが、kasasagi のモデルではない(`"format": "kasasagi"` がない) |
| `newerFormatVersion` | 使っている kasasagi より新しい形式で書かれている。kasasagi を新しくしてください |
| `invalidFormatVersion` | `formatVersion` が整数でないか、DB の種類とビューの有無に合わない |
| `unknownDatabase` | `database` が、対応していない値になっている |
| `missingProperty` | 必要な項目がない。`pointer` は、それを書くところを指します |
| `unknownProperty` | 知らない項目がある。綴りの誤りか、その DB にない指定です。そこで使える項目の名前は、`allowed` に出ます |
| `duplicateProperty` | 1 つの `{ }` の中に、同じ項目が 2 回以上ある。`line` と `column` は、2 つ目以降の場所です。残すほうを決めて、もう一方を消してください |
| `invalidValue` | 値の型か、書ける範囲が違う |

## 参照と組み合わせ

| `code` | 意味 |
|---|---|
| `unknownTable` | リレーションか `layout` が、ないテーブルを指している |
| `unknownColumn` | キー、インデックス、リレーションなどが、ないカラムを指している |
| `unknownDomain` | カラムが、ない型ドメインを指している |
| `repeatedColumn` | 1 つのキーやインデックスに、同じカラムを 2 回書いている |
| `typeOrDomainRequired` | カラムの `type` と `domain` の、両方があるか、どちらもない。片方だけを書きます |
| `foreignKeyColumnCountMismatch` | リレーションの親と子で、カラムの数が違う |
| `invalidViewOption` | 普通のビューかマテリアライズドビューの、片方だけで使える指定を、もう片方に書いている |

## 名前

| `code` | 意味 |
|---|---|
| `invalidName` | 名前が空か、使えない文字を含む |
| `reservedName` | DB が予約している名前 |
| `nameTooLong` | 名前が DB の上限より長い。PostgreSQL では、途中で切られます |
| `duplicateName` | 同じ名前がもうある。`pointer` は、重複しているものの 1 つを指します |
| `nameDiffersOnlyInCase` | 大文字と小文字だけが違う名前がある。DB の設定によっては重複します |

## カラムと型

| `code` | 意味 |
|---|---|
| `noColumns` | カラムが 1 つもない |
| `noPrimaryKey` | 主キーがない |
| `invalidType` | その DB にない型か、型の書き方の誤り |
| `notBuiltInType` | DB に組み込みの型ではない。拡張機能などで、先に用意しておく必要があります |
| `typeRequiresNewerVersion` | 対応している版のうち、新しいものにしかない型 |
| `textConvertedToNumber` | SQLite で、数字だけの文字列が数に変わる型 |
| `notNullNotAllowed` | 必須(NOT NULL)にできないカラムを、必須にしている |

## デフォルトと自動採番

| `code` | 意味 |
|---|---|
| `invalidDefault` | デフォルト値が、1 つの式になっていない。DDL に書けません |
| `identityWithDefault` | 自動採番のカラムに、デフォルト値もある |
| `invalidIdentityType` | 自動採番にできない型 |
| `identityNotKey` | 自動採番のカラムが、その DB で必要なキーになっていない |
| `multipleIdentities` | 自動採番のカラムが 2 つ以上ある |
| `invalidOnUpdateTimestamp` | `ON UPDATE CURRENT_TIMESTAMP` を使えない型か、桁数が型と違う |

## 上限

| `code` | 意味 |
|---|---|
| `tooManyColumns` | テーブルかビューのカラムが多すぎる |
| `tooManyKeyColumns` | 1 つのキーかインデックスのカラムが多すぎる |
| `tooManyClusteringColumns` | クラスタリングのカラムが多すぎる |
| `tooManyForeignKeys` | 1 つのテーブルの外部キーが多すぎる |
| `commentTooLong` | 論理名とコメントが、合わせて長すぎる |
| `rowTooLarge` | 1 行の大きさが、DB の上限を超える |
| `keyTooLong` | キーかインデックスの大きさが、DB の上限を超える |
| `queryTooLong` | ビューの SELECT 文が長すぎる |

## キーと外部キー

| `code` | 意味 |
|---|---|
| `invalidKeyColumnType` | 主キー、ユニーク制約、インデックス、外部キーに使えない型 |
| `indexCoversPrefixOnly` | インデックスが、カラムの先頭の部分だけのものになる |
| `referenceNotKey` | 参照先のカラムが、主キーでもユニークでもない。BigQuery では、主キーでない |
| `referenceOrderMismatch` | 参照先のカラムの並びが、キーの並びと違う |
| `unsupportedSelfReference` | その DB で作れない形で、自分のテーブルを参照している |
| `incompatibleTypes` | 親と子の型が合わず、外部キーを作れない |
| `differentTypes` | 外部キーは作れるが、親と子の型が違う |
| `setNullOnNotNull` | SET NULL だが、子のカラムが必須(NOT NULL) |
| `setDefaultWithoutDefault` | SET DEFAULT だが、子のカラムにデフォルト値がない |
| `setDefaultUnsupported` | その DB の外部キーでは、SET DEFAULT が働かない |

## DDL に出ないもの

| `code` | 意味 |
|---|---|
| `notInDdl` | その DB にないので、DDL に書かない指定 |

## パーティションとクラスタリング

| `code` | 意味 |
|---|---|
| `invalidPartition` | パーティションの式が使えない形か、ないカラムや使えない型のカラムを指している |
| `invalidClusteringColumnType` | クラスタリングに使えない型 |

## ビュー

| `code` | 意味 |
|---|---|
| `invalidQuery` | SELECT 文が、1 つの問い合わせとして読めない |
| `viewCycle` | ビューが、たどると自分に戻る |
| `unknownSource` | SELECT 文が読むテーブルかビューが、モデルにない |
| `unknownSourceColumn` | SELECT 文に、読むテーブルかビューにないカラムがある |
| `selectStar` | SELECT 文に `*` があるので、出力するカラムが決まらない |
| `viewColumnCountMismatch` | 書いてあるカラムの数が、SELECT 文の出力と違う |
| `viewColumnNameMismatch` | 書いてあるカラムの名前が、SELECT 文の出力と違う |
| `duplicateOutputColumn` | SELECT 文が、同じ名前のカラムを 2 つ以上出力する |
| `checkOptionNotAllowed` | 更新できない形のビューに、`WITH CHECK OPTION` を付けている |
| `readsEmptyView` | 中身を入れずに作るマテリアライズドビューを読むので、作るときに失敗する |
| `unqualifiedSource` | BigQuery のビューの SELECT 文で、データセットの名前を省いている |
| `notAllowedInMaterializedView` | マテリアライズドビューでは読めないものを、読んでいる |
| `notIncrementallyRefreshable` | 差分だけでは更新できない書き方が、SELECT 文にある |
| `invalidStaleness` | 許す古さ(`stalenessMinutes`)が範囲の外か、必要なのに書いていない |
| `previewFeature` | BigQuery のプレビュー機能を使っている |
