# MySQL

MySQL の設計、DDL の生成、DB からの取り込みができます。

| 項目 | 内容 |
|---|---|
| 確認している版 | 9.7 LTS、8.4 LTS |
| Cloud SQL for MySQL、Aurora MySQL | **試験的**です。[確認の範囲](#確認の範囲)を見てください |

- 8.4 より古い版には対応していません。取り込みでは、版を確かめてから止まります。
- MariaDB は別の種類として扱います。[MariaDB の説明](mariadb.md)を見てください。
- 上の 2 つ以外の新しい版では、取り込みを続け、確認していない版であることを知らせます。

## DB に接続して取り込む

「DB から取り込む」で「DB に接続する」を選び、接続先を入力します。`information_schema` の定義だけを、読み取り専用で読みます。

必要な権限は、対象のデータベースの `REFERENCES` だけです。定義は見えますが、テーブルのデータは読めないので、取り込み専用の利用者を作るときは、この権限を勧めます。

```sql
CREATE USER 'kasasagi'@'%' IDENTIFIED BY 'パスワード';
GRANT REFERENCES ON データベース.* TO 'kasasagi'@'%';
```

データを読める `SELECT` の権限がある利用者でも取り込めます。

`REFERENCES` だけでは、ビューはカラムしか読めず、一覧に「定義を読めなかったビュー」と出ます。SELECT 文も取り込むときは、ビューごとに次の権限を足します。

```sql
GRANT SELECT, SHOW VIEW ON データベース.ビュー TO 'kasasagi'@'%';
```

ビューの `SELECT` を与えると、その利用者は、ビューを通してデータを読めるようになります。kasasagi はデータを読みませんが、利用者のパスワードの扱いに気をつけてください。

空欄の項目には、kasasagi を起動したときの環境変数の値が使われます。`~/.my.cnf` は読みません。

| 環境変数 | 内容 |
|---|---|
| `MYSQL_HOST`、`MYSQL_TCP_PORT`、`MYSQL_DATABASE`、`MYSQL_USER`、`MYSQL_PWD` | 接続先、ユーザー、パスワード |
| `MYSQL_SSL_CA` | サーバーの証明書を確かめるための、CA 証明書のファイル |

通信は、選ばなければ暗号化されますが、接続先が本物かどうかは確かめません。ネットワーク越しの DB には、「暗号化し、サーバーの証明書も確かめる」を選んでください。DB が専用の認証局の証明書を使っているときは、CA 証明書(PEM 形式)を指定して起動します。

```sh
MYSQL_SSL_CA=~/certs/ca.pem ./kasasagi ~/myapp.kasasagi.json
```

## ファイルから取り込む

kasasagi から DB に直接つなげないときは、定義をファイルに書き出して読み込めます。

1. 「DB から取り込む」で「ファイルから読む」を選び、「SQL をコピー」を押して、`query.sql` に保存します。
2. DB に接続できる環境で実行し、結果をファイルに保存します。

   ```sh
   mysql --default-character-set=utf8mb4 --batch --raw --skip-column-names \
     -h ホスト -u ユーザー -p データベース < query.sql > schema.json
   ```

3. 画面で `schema.json` を選びます。

`mysqldump` の出力や、ほかの形式で保存した結果は読めません。

## Aurora MySQL

1. AWS の CA 証明書 [global-bundle.pem](https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem) をダウンロードします([AWS の説明](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/UsingWithRDS.SSL.html))。
2. `MYSQL_SSL_CA` に指定して起動します。
3. 取り込みの画面で「暗号化し、サーバーの証明書も確かめる」を選びます。ホストには、クラスターのエンドポイントを入力します。

IAM 認証を使うときは、パスワードの欄に `aws rds generate-db-auth-token` で作ったトークンを貼り付けます。トークンは 15 分で使えなくなります。トークンを送るのは、サーバーの証明書を確かめる設定のときだけです。

## Cloud SQL for MySQL

[Cloud SQL Auth Proxy](https://docs.cloud.google.com/sql/docs/mysql/sql-proxy) を使う方法をお勧めします。

1. kasasagi と同じ PC で Auth Proxy を起動します。

   ```sh
   ./cloud-sql-proxy --port 3306 プロジェクト:リージョン:インスタンス
   ```

2. [localhost の DB](../usage.md#localhost-の-db) と同じ手順で接続します。Cloud SQL までの通信は Auth Proxy が暗号化するので、「通信の暗号化」は「暗号化しない」を選びます。

## DDL とモデルの決まり

- **データベース名**は省けます。省くと、DDL は接続しているデータベースにテーブルを作ります。「モデルの設定」で指定すると、`CREATE DATABASE IF NOT EXISTS` と、`データベース.テーブル` の形の名前を出力します。
- **自動採番**は `AUTO_INCREMENT` になります。主キーかインデックスの先頭のカラムに、テーブルごとに 1 つだけ使えます。
- **デフォルト**の式は、必要な括弧を付けて出力します。`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP` のように、更新したときの値も書けます。
- **論理名とコメント**は、テーブルとカラムの `COMMENT` になります。
- **ユニークなインデックス**は、降順のカラムを含まなければ、ユニーク制約として取り込みます。MySQL では同じものだからです。
- **外部キーのカラムのインデックス**は、MySQL が自動で作ります。取り込みでは、外部キーと名前もカラムも同じインデックスを、自動で作られたものとみなして除きます。
- カラムが自分自身を参照する外部キーは、MySQL では作れないので、エラーにします。同じテーブルの別のカラムは参照できます。
- 主キーの名前は、MySQL では常に `PRIMARY` なので、モデルに書いてあっても使いません。
- `VECTOR` 型は、8.4 では使えません。
- 文字の長さの検査は、文字コードが `utf8mb4` であるものとして行います。
- **ビュー**は、`CREATE VIEW` で作ります。MySQL はビューにコメントを付けられないので、論理名とコメントは DDL の中の説明として出力します。
- 途中で失敗した DDL は、失敗する前に作ったテーブルが残ります。空のデータベースで試してから使ってください。

文字コード、照合順序、ストレージエンジンの指定、`FULLTEXT` などの特別なインデックス、カラムの先頭だけのインデックスは扱いません。取り込みでは一覧に出します。

## ビューの取り込み

- MySQL は SELECT 文を書き直して保存するので、書いたときの改行とコメントは残りません。長い 1 行の文になります。
- 取り込んだデータベースの名前は、SELECT 文から外します。別の名前のデータベースにも作れるようにするためです。データベースと同じ名前の別名があるビューでは、区別できないので外さず、一覧に出します。
- 作成者(`DEFINER`)は取り込まず、一覧に出します。DDL を実行した人が作成者になるので、作った人の権限で読むビューでは、読める範囲が変わることがあります。
- 元のテーブルがなくなっているなど、壊れているビューは、一覧に出します。

## 確認の範囲

| 内容 | 確認の方法 |
|---|---|
| DDL の実行と、両方の方法での取り込み | MySQL 9.7 と 8.4 で、変更のたびに自動で確かめています |
| 専用の認証局の証明書を使う接続 | テスト用の認証局を作り、MySQL 8.4 で確かめています |
| Cloud SQL と Aurora への接続、Auth Proxy、IAM 認証 | **確かめていません。** 上の手順は、各サービスの公式の文書をもとにしています |

Cloud SQL や Aurora で動いたかどうかは、[動作の報告](https://github.com/yhsgw/kasasagi/issues/new/choose)で教えてください。
