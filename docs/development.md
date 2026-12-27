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
| `./dev test-package` | [配布用のパッケージ](#配布用のパッケージ)の中身と、入れて動かすこと |
| `./dev check` | 上のすべてと、Node.js 24.15 でのサーバーのテスト |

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

`./dev test-app` と `./dev test-package` はコンテナの外で動きます。どちらも `docker` を使い、`./dev test-app` は `curl`、`git`、`script` も使います。

## よく使うコマンド

| したいこと | コマンド |
|---|---|
| コードを整形する | `./dev format` |
| 依存ライブラリを加える、更新する | `./dev deps <パッケージ名>` |
| 保存形式を変えたあとに、JSON Schema を作り直す | `./dev run npm run schema` |
| 開発用のコンテナを片付ける | `./dev down` |

すべてのコマンドは `./dev help` で見られます。

## 配布用のパッケージ

コンテナを使わずに Node.js で直接動かすための、npm 形式のパッケージを作れます。まだ公開していません。

```sh
./dev package        # out/kasasagi-<版>.tgz を作る。公開はしない
./dev test-package   # 作って、通信できないコンテナの中に入れて確かめる
```

- コードを JavaScript に変換し、使っているライブラリも含めて `lib/` にまとめます。入れるときに、ほかのパッケージは要りません。
- `packaging/` のファイルは、そのまま入ります。`bin/kasasagi.js` が Node.js の版を確かめ、画面とコマンドを振り分けます。対応するのは、24.15 以上の 24 系と 26 系です。`bin/kasasagi.js` は、古い Node.js でも理由を出せるように、古い書き方だけを使います。
- パッケージの `package.json` は `scripts/build-package.ts` が作ります。リポジトリの `package.json` は、間違えて公開しないように `"private": true` のままにします。
- 含めたライブラリのライセンスを `THIRD-PARTY-LICENSES.md` にまとめます。MIT、ISC、BSD、Apache-2.0 のほかのものや、本文が見つからないものが混ざると、作るのに失敗します。
- 同じソースと同じ開発用のイメージからは、いつ、どこで作っても、同じ中身になります。

`./dev test-package` は、次のことを確かめます。

- 入っているファイルが決まったものだけで、作った PC の場所や利用者の名前が残っていないこと。ファイルを増やしたときは、`test/package/contents.test.ts` の一覧も直します
- Node.js 24.15.0、24 系の新しい版、26 で、起動、保存、SQLite の読み取り、4 つのコマンドが動くこと。フォルダに入れる、`-g`、`npx`、`npm link` のそれぞれで確かめます
- DB を使わない操作では通信しようとしないことと、決まったファイルのほかに何も書かないこと
- 対応していない Node.js 22 と 20 では、必要な版を出して終わること
- 使い捨ての PostgreSQL と MySQL で、`ddl`、`compare`、`alter` が動くこと。`alter` は PostgreSQL だけです
- 画面テストのうち、起動、開く、新しく作る、別名で保存、最近使ったファイル

24.15.0 は、対応する下限の版で確かめるためのもので、`docker/Dockerfile` で古いまま固定しています。24 系の新しい版は `compose.yaml` にあり、Dependabot で上げます。

## 知っておくとよいこと

- 依存ライブラリはコンテナの中にだけあり、リポジトリに `node_modules` はできません。このため、PC で動くエディタでは、ライブラリの型の補完が効きません。
- コンテナの中で作ったファイルも、実行した人の所有になります。
- Docker イメージの版はダイジェストで、依存ライブラリの版は `package-lock.json` で固定しています。インストールのときに、パッケージのスクリプトは実行しません。
- 依存ライブラリを加えるときは、MIT License で配布できるライセンスかどうかを確かめてください。画面と、サーバーやコマンドで使うものは、[配布用のパッケージ](#配布用のパッケージ)を作るときにも確かめます。
- 保存形式を変えるときは、`formatVersion` を 1 増やし、古い版からの変換を `src/core/file.ts` に加えてください。
- DDL や取り込みの結果は、`test/frozen` に保存したものと比べます。出力を意図して変えたときだけ、`--update` を付けてテストを動かし、差分を確かめてください。
