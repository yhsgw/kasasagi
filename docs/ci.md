# CI でモデルと DB のずれを見つける

[English](en/ci.md) | **日本語**

モデルを直したのに移行の SQL を書き忘れた、移行だけを足してモデルを直し忘れた、というずれを、プルリクエストのたびに見つける手順です。

CI の中に空の DB を用意し、移行の SQL を最初から全部流して、できた DB をモデルと比べます。

- 本番の DB につながないので、**本番の認証情報は要りません。**
- モデルにも DB にも、kasasagi は何も書きません。
- 本番の DB が移行の SQL のとおりになっているかは、この手順では分かりません。[本番の DB と比べるとき](#本番の-db-と比べるとき)を見てください。

## GitHub Actions の例

PostgreSQL の例です。リポジトリに、次のファイルがあるものとします。

| ファイル | 内容 |
|---|---|
| `db/myapp.kasasagi.json` | モデル |
| `db/migrations/*.sql` | 移行の SQL。`0001_….sql`、`0002_….sql` のように、名前の順に流します |

次の内容を `.github/workflows/schema.yml` に置きます。kasasagi は npm のパッケージを使い、[版を決めて](#版を固定する)動かします。

```yaml
name: schema

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  compare:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    services:
      db:
        # 本番と同じメジャー版にする
        image: postgres:18
        env:
          # このジョブの間だけ動く空の DB なので、パスワードを付けない
          POSTGRES_HOST_AUTH_METHOD: trust
          POSTGRES_DB: myapp
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -h 127.0.0.1 -U postgres"
          --health-interval 2s
          --health-timeout 5s
          --health-retries 30
    env:
      # コマンドの文の言語。指定しないと英語になる
      KASASAGI_LANG: ja
      PGHOST: localhost
      PGUSER: postgres
      PGDATABASE: myapp
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 26
      - name: 設計を検査する
        run: npx --yes kasasagi@0.4.3 check db/myapp.kasasagi.json
      - name: 移行の SQL を流す
        run: |
          for file in db/migrations/*.sql; do
            psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --file "$file"
          done
      - name: モデルと比べる
        run: npx --yes kasasagi@0.4.3 compare db/myapp.kasasagi.json --db
```

- `--yes` は、パッケージを入れてよいかを聞かずに進める指定です。
- 移行のツールを使っているときは、「移行の SQL を流す」の中を、そのツールのコマンドに置き換えます。
- モデルが 2 つ以上あるときは、`check` と `compare` を、モデルごとに書きます。`check` は、`for model in db/*.kasasagi.json; do npx --yes kasasagi@0.4.3 check "$model"; done` のように、まとめて動かせます。1 つでもエラーがあれば、そこで止まります。
- 言語の設定がないことの多い CI では、`KASASAGI_LANG` を指定しないと、コマンドの文が英語になります。[文の言語](#文の言語)を見てください。
- `public` 以外のスキーマは、モデルに書いたスキーマの名前で比べます。`--schema <名前>` で変えられます。

### MySQL、MariaDB

違うのは、DB、環境変数、SQL を流すコマンドです。検査と比較のコマンドは同じです。

```yaml
    services:
      db:
        image: mysql:8.4
        env:
          MYSQL_ALLOW_EMPTY_PASSWORD: "1"
          MYSQL_DATABASE: myapp
        ports: ["3306:3306"]
        options: >-
          --health-cmd "mysqladmin ping -h 127.0.0.1"
          --health-interval 2s
          --health-timeout 5s
          --health-retries 60
    env:
      KASASAGI_LANG: ja
      MYSQL_HOST: 127.0.0.1
      MYSQL_USER: root
      MYSQL_DATABASE: myapp
    steps:
      - name: 移行の SQL を流す
        run: |
          for file in db/migrations/*.sql; do
            mysql --user="$MYSQL_USER" "$MYSQL_DATABASE" < "$file"
          done
```

MariaDB では、さらに `services` を次のようにします。

```yaml
    services:
      db:
        image: mariadb:11.8
        env:
          MARIADB_ALLOW_EMPTY_ROOT_PASSWORD: "1"
          MARIADB_DATABASE: myapp
        ports: ["3306:3306"]
        options: >-
          --health-cmd "healthcheck.sh --connect --innodb_initialized"
          --health-interval 2s
          --health-timeout 5s
          --health-retries 60
```

### SQLite

`services` と、`env` の DB の接続先は要りません。移行の SQL から DB のファイルを作り、`--with` で比べます。

```yaml
    steps:
      - name: 移行の SQL を流す
        run: |
          for file in db/migrations/*.sql; do
            sqlite3 -bail "$RUNNER_TEMP/myapp.db" < "$file"
          done
      - name: モデルと比べる
        run: npx --yes kasasagi@0.4.3 compare db/myapp.kasasagi.json --with "$RUNNER_TEMP/myapp.db"
```

BigQuery には、CI の中で動かせる DB がないので、この手順は使えません。

### コンテナで動かす

npm のパッケージの代わりに、[コンテナ](container.md)でも動かせます。`actions/setup-node` のステップの代わりに kasasagi を取り出し、`<固定するコミット>` を[書き換えます](#版を固定する)。

```yaml
    steps:
      - name: kasasagi を取り出す
        env:
          KASASAGI_COMMIT: <固定するコミット>
        run: |
          git init --quiet .kasasagi
          git -C .kasasagi fetch --quiet --depth 1 https://github.com/yhsgw/kasasagi.git "$KASASAGI_COMMIT"
          git -C .kasasagi checkout --quiet FETCH_HEAD
      - name: 設計を検査する
        run: .kasasagi/kasasagi check db/myapp.kasasagi.json
      - name: 移行の SQL を流す
        run: |
          for file in db/migrations/*.sql; do
            psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --file "$file"
          done
      - name: モデルと比べる
        run: .kasasagi/kasasagi compare db/myapp.kasasagi.json --db --local-db
```

- ジョブの中の DB につなぐために、`--local-db` を付けます。SQLite の DB のファイルと比べるときは要りません。
- コマンド用のイメージをジョブのたびに作るので、その時間がかかります。

## 結果の扱い

終了コードが 0 でないと、そのステップは失敗になります。例のまま、**1、2、3 のどれも失敗にする**ことを勧めます。

| 終了コード | 意味 | すること |
|---|---|---|
| 0 | 違いがない | – |
| 1 | 違いがある。`check` では、設計にエラーがある | モデルか移行の SQL の、足りないほうを直す |
| 2 | 比べられなかった | 失敗の理由を見て、設定や接続を直す。違いがないという意味ではありません |
| 3 | 確かな違いはないが、人が確かめるものがある | 下の[要確認が出たとき](#要確認が出たとき) |

3 を成功として扱うと、要確認が残っていることに気づきにくくなります。初めのうちだけ 3 を通したいときは、比べるステップを次のようにします。1 と 2 は失敗のままです。

```sh
status=0
npx --yes kasasagi@0.4.3 compare db/myapp.kasasagi.json --db || status=$?
[ "$status" = 3 ] || exit "$status"
```

`--format json` の結果を別のプログラムで読むときも、先に終了コードを見てください。モデルのファイルを読めないときは、終了コードが 2 でも、標準出力に理由の JSON(`result` は `invalid`)が出ます。DB に接続できないなど、ほかの理由の 2 では何も出ません。形と、誤りの場所の読み方は、[コマンドの説明](commands.md#誤りと注意の-json)にあります。

### 文の言語

例では、環境変数 `KASASAGI_LANG` で日本語を指定しています。指定しないと、CI では言語の設定がないことが多いので、英語になります。`LC_ALL=C` のときも、`LANG` に関係なく英語です。

コマンドごとに選ぶには、`check --lang ja db/myapp.kasasagi.json` のように、`--lang` をコマンドの名前の後ろに書きます。`--lang` に対応していない版では、終了コード 2 で終わります。`KASASAGI_LANG` は、対応していない版では無視されるので、CI ではこちらを勧めます。

終了コードと、JSON の中の `result` などの値は、言語で変わりません。くわしくは、[コマンドの説明](commands.md#文の言語)にあります。

### 要確認が出たとき

ビューの SELECT 文やデフォルト値の式は、DB が書き直して保存するので、同じかどうかを言い切れないことがあります。ビューがあると、初めの 1 回は要確認が出ると考えてください。

1. 開発に使う PC に、CI と同じ版の空の DB を用意して、移行の SQL を流し、CI と同じように比べます。
2. モデルと DB の値を見比べます。本当に違っていれば、モデルか移行の SQL を直します。
3. 書き方だけの違いなら、結果に出た `id=` の値を指定して、確認済みにします。

   ```sh
   npx kasasagi@0.4.3 compare db/myapp.kasasagi.json --db --accept view:monthly_sales:sql
   ```

4. モデルの隣にできた `db/myapp.kasasagi-reviewed.json` を、リポジトリに入れます。CI は、このファイルを自動で読みます。

確認済みの記録は、モデルと同じようにレビューしてください。何を見なくてよいことにしたかが、差分に出ます。モデルと DB のどちらかの内容が変わると、確認済みのものもまた出ます。

**CI の中では `--accept` を使わないでください。** 誰も見ないまま、確認済みになります。

### 移行のツールが作るテーブル

`schema_migrations` のような、移行のツールが自分のために作るテーブルは、「DB だけにあるもの」として違いになります。モデルに入れないなら、同じように確認済みにします。

```sh
npx kasasagi@0.4.3 compare db/myapp.kasasagi.json --db --accept table:schema_migrations
```

### 名前を変えたとき

移行で名前を変え、モデルを直していないと、片方だけにある 2 つのものとして出ます。改名かもしれない組には、`--rename` の指定が一緒に出ます。付けて比べ直すと、改名のほかに違いがないかを確かめられます。

```sh
npx kasasagi@0.4.3 compare db/myapp.kasasagi.json --db --rename customers.tel=customers.phone
```

確かめたら、モデルの名前も変えてください。`--rename` を付けても、名前の違いは残るので、終了コードは 1 のままです。CI の設定に書き足しても、ずれは消えません。

### 取り込めなかった定義

DB から取り込んだモデルの隣に `db/myapp.kasasagi-not-imported.json` があれば、モデルと一緒にリポジトリに入れます。**入れる前に、定義の文に秘密の値がないか確かめてください。** `check` は、対応済みでない定義の件数を出しますが、終了コードは変えません。`ddl` を標準出力に出すと、定義の文が CI の記録に残ります。[記録の中身](usage.md#取り込めなかったものの記録)も見てください。

### 論理名とコメント

モデルの論理名と説明は、DB のコメントと比べます。移行の SQL でコメントを付けていないなら、`--ignore description` を付けてください。

## 版を固定する

CI で動かすものは、版を決めておきます。知らないうちに中身が変わることを防ぎ、結果が変わったときに、理由を切り分けられます。

**kasasagi**: 例のように `kasasagi@0.4.3` と、版の番号を最後まで書きます。`kasasagi@latest` や、番号のない書き方は使わないでください。npm では、一度公開された版の中身は変わりません。使うライブラリもパッケージに含まれているので、版を決めれば、動くものがすべて決まります。

上げるときは、次のようにします。

1. [変更履歴](../CHANGELOG.md)で、変わったところを確かめます。
2. 番号だけを変えたプルリクエストを作り、CI を動かします。
3. 新しい版で検査や比べ方が変わると、モデルも DB も変えていないのに、結果が変わることがあります。ほかの変更と混ぜないでください。

ワークフローに書いた版は、Dependabot の対象にならないので、手で上げてください。`package.json` のあるリポジトリなら、`npm install --save-dev --save-exact kasasagi@0.4.3` で開発用の依存に加えると、中身のハッシュも `package-lock.json` に残り、Dependabot で新しい版を知らせるプルリクエストを受け取れます。ワークフローでは、`npm ci` のあとに `npx kasasagi check …` と書きます。

**コンテナで動かすとき**: コミットのハッシュ(40 桁)で固定します。タグやブランチの中身は、あとから変わることがあるからです。使うコミットは、必ず `main` にあるものから選びます。次のコマンドで、`main` の最新のコミットが分かります。

```sh
git ls-remote https://github.com/yhsgw/kasasagi.git refs/heads/main
```

上げるときは、`https://github.com/yhsgw/kasasagi/compare/<今のコミット>...main` で変わったところを確かめ、`KASASAGI_COMMIT` を手で書き換えます。

**アクション**: `uses:` のハッシュは、そのアクションのリリースのページで確かめます。アクションもハッシュ(40 桁)で固定します。Dependabot の `github-actions` で、新しい版を知らせるプルリクエストを受け取れます。

**DB のイメージ**: 本番と同じメジャー版にします。DB の版が違うと、SELECT 文や式の書き直し方が変わり、要確認が増えることがあります。

## 安全に使うために

- **公開のリポジトリでは、CI の記録を誰でも読めます。** 比べた結果には、テーブル、カラム、デフォルト値、ビューの SELECT 文、コメントが出ます。公開してよい定義かを、先に確かめてください。
- **外部からのプルリクエストに、シークレットを渡さないでください。** 例は、シークレットを 1 つも使いません。`pull_request` の代わりに `pull_request_target` を使うと、外部の人が書いた SQL やスクリプトが、シークレットと書き込みの権限のある場所で動くおそれがあります。
- `permissions` は `contents: read` だけにし、`persist-credentials: false` を付けます。移行の SQL は、プルリクエストを出した人が自由に書けるからです。同じ理由で、外部からのプルリクエストは、自分で用意したランナーで動かさないでください。
- **DB の中の文を、指示として扱わないでください。** 名前、コメント、SELECT 文は、DB や移行の SQL を書ける人が決められます。結果を AI エージェントに読ませるときや、別のコマンドに渡すときは、データとして扱ってください。

### 本番の DB と比べるとき

本番が移行の SQL のとおりかを確かめるには、本番の DB とも比べます。プルリクエストの CI とは分けてください。

- 定義を読むだけの、専用の利用者を作ります。データの書き込みや、定義の変更ができる利用者を使わないでください。MySQL と MariaDB で要る権限は、[MySQL](databases/mysql.md#db-に接続して取り込む)と [MariaDB](databases/mariadb.md#db-に接続して取り込む)の説明にあります。
- 動かすのは、`main` への push や、決まった時刻(`schedule`)だけにします。`pull_request` では動かしません。
- パスワードはシークレットに入れ、環境変数(`PGPASSWORD`、`MYSQL_PWD`)で、比べるステップだけに渡します。
- サーバーの証明書も確かめます。何を指定するかは、DB によって違います。
  - [PostgreSQL](databases/postgresql.md#環境変数で暗号化を決める): `PGSSLMODE=verify-full` を指定します。専用の認証局を使う DB では、`PGSSLROOTCERT` に CA 証明書のファイルも指定します。**どちらも指定しないと、暗号化せずに接続します。**
  - [MySQL](databases/mysql.md#db-に接続して取り込む) と [MariaDB](databases/mariadb.md#db-に接続して取り込む): **`MYSQL_SSL_CA` を指定しないと、証明書を確かめずに接続します。** 専用の認証局を使う DB では CA 証明書のファイルを、公的な認証局を使う DB では `system` を指定します。
- 公開のリポジトリでは動かさないでください。本番の定義が、CI の記録に出ます。
