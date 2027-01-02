# PostgreSQL

[English](../en/databases/postgresql.md) | **日本語**

PostgreSQL の設計、DDL の生成、DB からの取り込みができます。

| 項目 | 内容 |
|---|---|
| 確認している版 | 19、18、15 |
| Cloud SQL for PostgreSQL、Aurora PostgreSQL | **試験的**です。[確認の範囲](#確認の範囲)を見てください |

取り込みの操作は[使い方](../usage.md#db-からの取り込み)を見てください。このページでは、接続のしかたを説明します。

## 環境変数

取り込みの画面で空欄にした項目には、kasasagi を起動したときの環境変数の値が使われます。

| 環境変数 | 内容 |
|---|---|
| `PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER`、`PGPASSWORD` | 接続先、ユーザー、パスワード |
| `PGPASSFILE` | パスワードを書いたファイル。指定がなければ `~/.pgpass` |
| `PGSSLMODE` | [通信の暗号化](#環境変数で暗号化を決める)。画面では、「環境変数に従う」を選んだときに使います |
| `PGSSLROOTCERT` | サーバーの証明書を確かめるための認証局。専用の認証局なら CA 証明書のファイル、公的な認証局なら `system` |

## サーバーの証明書を確かめる

ネットワーク越しの DB には、「暗号化し、サーバーの証明書も確かめる」を選んで接続してください。接続先が本物かどうかを確かめられます。

クラウドや社内の DB は、専用の認証局の証明書を使っていることがあります。そのときは、認証局の CA 証明書(PEM 形式)を環境変数で指定して起動します。`PGSSLMODE` を指定していなければ、画面で「環境変数に従う」を選んだままでも、証明書を確かめます。

```sh
PGSSLROOTCERT=~/certs/ca.pem kasasagi ~/myapp.kasasagi.json
```

公的な認証局の証明書を使う DB なら、「暗号化し、サーバーの証明書も確かめる」を選べば、`PGSSLROOTCERT` は要りません。指定がないときと `system` のときは、Node.js が信頼する認証局(ふつうは Node.js に付属の一覧)で確かめます。OS に追加した認証局は使いません。社内の認証局などの証明書を使う DB には、`system` ではつながらないので、CA 証明書のファイルを指定してください。

### 環境変数で暗号化を決める

画面で「環境変数に従う」を選んだときと、[`compare --db`](../commands.md#db-と比べる)、[`alter --db`](../commands.md#db-を変える-sql-を作る)では、`PGSSLMODE` に従います。

| `PGSSLMODE` | 動き |
|---|---|
| `verify-full`、`verify-ca`、`require`、`prefer` | 暗号化し、証明書とホスト名を確かめます。4 つとも同じです |
| `no-verify` | 暗号化しますが、証明書は確かめません |
| `disable`、`allow` | 暗号化しません |
| 指定なし | `PGSSLROOTCERT` に CA 証明書のファイルか `system` を指定していれば、`verify-full` と同じです。なければ暗号化しません |

- 証明書とホスト名を確かめるときは、確かめられないサーバーと、暗号化に対応していないサーバーにはつながりません。
- `PGSSLROOTCERT` を設定したまま、同じ PC の DB や Cloud SQL Auth Proxy のように、暗号化しない接続先につなぐときは、`PGSSLMODE=disable` も指定します。画面では「暗号化しない」も選べます。
- ホストが `/` で始まる Unix ソケットの DB には、`PGSSLMODE` を指定しなければ、`PGSSLROOTCERT` があっても、暗号化せずにつなぎます。
- 表にない値のときは、接続せずに止まります。大文字と小文字は区別します。

## Aurora PostgreSQL

1. AWS の CA 証明書 [global-bundle.pem](https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem) をダウンロードします([AWS の説明](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/UsingWithRDS.SSL.html))。
2. `PGSSLROOTCERT` に指定して起動します。
3. 取り込みの画面で「暗号化し、サーバーの証明書も確かめる」を選びます。ホストには、クラスターのエンドポイントを入力します。

IAM 認証を使うときは、パスワードの欄に `aws rds generate-db-auth-token` で作ったトークンを貼り付けます。トークンは 15 分で使えなくなります。

## Cloud SQL for PostgreSQL

[Cloud SQL Auth Proxy](https://docs.cloud.google.com/sql/docs/postgres/sql-proxy) を使う方法をお勧めします。暗号化と接続の許可は Auth Proxy が受け持つので、CA 証明書の指定は要りません。

1. kasasagi と同じ PC で Auth Proxy を起動します。

   ```sh
   ./cloud-sql-proxy --port 5432 プロジェクト:リージョン:インスタンス
   ```

2. [localhost の DB](../usage.md#localhost-の-db) と同じ手順で接続します。

IAM データベース認証を使うときは、Auth Proxy に `--auto-iam-authn` を付けます。

Auth Proxy を使わずに接続するときは、インスタンスの CA 証明書を `PGSSLROOTCERT` に指定します。証明書の名前が接続先のホスト名と一致しないインスタンスには、証明書を確かめる設定では接続できません。`PGSSLROOTCERT` だけを指定したときも同じです。

## ビュー

- 論理名とコメントは、`COMMENT ON VIEW` と `COMMENT ON COLUMN` になります。
- 「使う人の権限で読む」を選ぶと、`security_invoker` を付けます。PostgreSQL 15 より古い版では使えません。
- 取り込みに特別な権限は要りません。ビューやテーブルのデータを読めない利用者でも、定義を読めます。
- PostgreSQL は SELECT 文を書き直して保存するので、取り込むと、書いたときの改行とコメントは残りません。
- `security_barrier`、ビューのカラムの既定値、ルール、トリガーは扱いません。取り込みでは一覧に出します。

### マテリアライズドビュー

**データは、自動では新しくなりません。** kasasagi が出力するのは、作る文だけです。更新は、`REFRESH MATERIALIZED VIEW` をご自身で実行するか、定期的に実行されるように設定してください。

- 読み取りを止めずに更新する `REFRESH MATERIALIZED VIEW CONCURRENTLY` には、ユニークインデックスが必要です。編集欄の「インデックス」のタブで作れます。
- 「中身を入れずに作る」を選ぶと、`WITH NO DATA` を付けます。一度更新するまで、読むと失敗します。
- 権限と更新の検査は指定できません。PostgreSQL にないためです。
- 式のインデックス、`fillfactor` などの保存の指定、別の表領域は扱いません。取り込みでは一覧に出します。

## 取り込みで知らせないもの

[取り込めない定義](../usage.md#取り込まれないもの)のうち、次のものは一覧にも記録にも出ません。ほかにもあるかもしれないので、DDL を本番で使う前に、`pg_dump --schema-only` の出力と見比べることを勧めます。

- 所有者と、スキーマや型、データベースに付けた権限
- サブスクリプション、外部サーバー、ユーザーマッピング。接続先やパスワードが書かれることがあるので、読みません
- どのカラムにも使われていない `DOMAIN`、`CREATE TABLE … OF` で使った型とのつながり、スキーマのコメント
- 速さと大きさだけに関わる指定。`STORAGE`、圧縮の方式、統計の細かさ、主キーの `fillfactor`、`CLUSTER` など

パブリケーション、イベントトリガー、キャスト、演算子、照合順序、全文検索の定義、拡張は、名前だけを出します。中身が変わっても分かりません。拡張とイベントトリガーは、スキーマではなくデータベースのものなので、どのスキーマを取り込んでも出ます。

拡張は、初めからある `plpgsql` を除いて、すべて出します。取り込むスキーマで使っているかどうかは調べないので、要らないものも出ることがあります。**使っている型や関数が拡張のものだと、DDL は先に `CREATE EXTENSION` を実行しておかないと失敗します。** 版は出しません。版もそろえたいときは、元のデータベースで `psql` の `\dx` を使って確かめてください。

## 確認の範囲

| 内容 | 確認の方法 |
|---|---|
| DDL の実行と取り込み | PostgreSQL 19、18、15 で、変更のたびに自動で確かめています |
| 専用の認証局の証明書を使う接続 | テスト用の認証局を作り、PostgreSQL 18 で確かめています |
| Cloud SQL と Aurora への接続、Auth Proxy、IAM 認証 | **確かめていません。** 上の手順は、各サービスの公式の文書をもとにしています |

Cloud SQL や Aurora で動いたかどうかは、[動作の報告](https://github.com/yhsgw/kasasagi/issues/new/choose)で教えてください。
