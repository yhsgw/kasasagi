# 開発のしかた

必要なのは Docker だけです。Linux では Docker Engine と Compose、macOS では Docker Desktop などを使います。Node.js や依存ライブラリはコンテナに入るので、PC に入れる必要はありません。

コードの構成は[設計と安全性](design.md)を見てください。

## 始め方

```sh
./dev setup    # 最初に 1 回と、依存ライブラリが変わったとき
./dev start    # 開発サーバーを起動する
./dev check    # lint、型検査、ビルド、すべてのテスト
```

`./dev start` は例の `examples/shop.kasasagi.json` を開きます。画面で保存すると例のファイルが変わるので、試すときは別のファイルを指定してください。指定できるのは、リポジトリの中のファイルだけです。リポジトリの直下に置いた `*.kasasagi.json` は、git の対象になりません。

```sh
./dev start my.kasasagi.json
```

ポートは 5173 です。環境変数 `KASASAGI_DEV_PORT` で変えられます。

## テスト

| コマンド | 確かめること |
|---|---|
| `./dev fast` | lint、型検査、単体テスト、サーバーのテスト。SQLite の DDL の実行と取り込みも含みます |
| `./dev test-db` | PostgreSQL 19、18、15、MySQL 9.7、8.4、MariaDB 12.3、11.8、11.4 での、DDL の実行と取り込み。PostgreSQL では、`alter` の SQL と、[止めずに、安全に変える手順](safe-changes.md)の SQL も流します |
| `./dev test-e2e` | ブラウザでの操作 |
| `./dev test-app` | 実行用イメージと、`./kasasagi` での起動(複数のファイルとフォルダ、リンク、ポート、ブラウザの自動起動を含みます。本物のブラウザは開きません)、`check`、`ddl`、`compare`、`alter` のコマンド。[CI の手引き](ci.md)の例を取り出し、使い捨ての DB で書いてあるとおりに動かします |
| `./dev check` | 上のすべて |

テスト用の DB は、テストのたびに起動します。データはメモリだけに置き、ポートは PC に公開しません。

違いの取り入れは、でたらめに変えたモデルでも確かめます。回数と乱数の種は決めてあり、失敗すると種を表示します。環境変数で変えて動かすには、`ADOPT_TIMES`(回数)と `ADOPT_SEED`(最初の種)を使います。

```sh
./dev run sh -c "ADOPT_SEED=1234 ADOPT_TIMES=1 npx vitest run --configLoader native --project unit adopt-"
```

`alter` の SQL も、データ、トリガー、ビューなどを混ぜたでたらめな DB に流して確かめます。改名と `--include` を混ぜたもの(`alter-chosen-random`)もあります。`ALTER_DB_TIMES`(版ごとの回数)と `ALTER_SEED`(最初の種)で変えられます。1 つの種だけを流すときは、次のように DB を起動しておきます。

```sh
HOST_UID=$(id -u) HOST_GID=$(id -g) docker compose up -d --wait db-new db-18 db-old
./dev run sh -c "ALTER_SEED=1234 ALTER_DB_TIMES=1 npx vitest run --configLoader native --project db alter-random"
./dev down
```

`./dev test-app` だけはコンテナの外で動き、`docker`、`curl`、`git`、`script` を使います。

## よく使うコマンド

| したいこと | コマンド |
|---|---|
| コードを整形する | `./dev format` |
| 依存ライブラリを加える、更新する | `./dev deps <パッケージ名>` |
| 保存形式を変えたあとに、JSON Schema を作り直す | `./dev run npm run schema` |
| 開発用のコンテナを片付ける | `./dev down` |

すべてのコマンドは `./dev help` で見られます。

## 知っておくとよいこと

- 依存ライブラリはコンテナの中にだけあり、リポジトリに `node_modules` はできません。このため、PC で動くエディタでは、ライブラリの型の補完が効きません。
- コンテナの中で作ったファイルも、実行した人の所有になります。
- Docker イメージの版はダイジェストで、依存ライブラリの版は `package-lock.json` で固定しています。インストールのときに、パッケージのスクリプトは実行しません。
- 依存ライブラリを加えるときは、MIT License で配布できるライセンスかどうかを確かめてください。
- 保存形式を変えるときは、`formatVersion` を 1 増やし、古い版からの変換を `src/core/file.ts` に加えてください。
- DDL や取り込みの結果は、`test/frozen` に保存したものと比べます。出力を意図して変えたときだけ、`--update` を付けてテストを動かし、差分を確かめてください。
