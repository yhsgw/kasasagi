# kasasagi

[English](README.md) | **日本語**

ER 図を描きながら PostgreSQL、MySQL、MariaDB、SQLite、BigQuery のテーブルとビューを設計する、ブラウザで操作するローカルアプリです。

- **ER 図から DDL を作れます。** 主キー、外部キー、インデックス、コメント、ビューまで出力し、実行すると失敗する設計は先に知らせます。
- **既存の DB から ER 図を起こせます。** テーブルとビューの定義を読み取り専用で読み、図に並べます。
- **設計の変更を git で追えます。** 1 カラム 1 行の JSON で保存するので、差分をそのままレビューできます。
- **ローカルで動きます。** 設計を外部に送らず、DB の接続情報も保存しません。

![図書館の例を開いた画面。左にテーブルとビューの一覧、右に書籍、蔵書、貸出、利用者などのテーブルと、貸出中の蔵書、延滞中の貸出などのビューが、線でつながって並んでいる](docs/images/diagram.png)

## 主な機能

| 機能 | 内容 |
|---|---|
| 図の編集 | テーブルの配置と自動での整列、リレーションの作成、元に戻す・やり直し |
| 図の読み取り | 名前での検索、選んだテーブルの関係の強調、論理名と物理名の切り替え、キーだけ・名前だけの表示 |
| テーブルの設計 | カラム、主キー、ユニーク制約、インデックス、自動採番、デフォルト値、コメント。キーボードだけで続けて入力できます |
| リレーション | 複合キー、自己参照、多重度、`ON DELETE` / `ON UPDATE` |
| ビュー | `SELECT` 文とカラムの編集、元になるテーブルとの線、変更の影響を受けるビューの確認。PostgreSQL と BigQuery ではマテリアライズドビューも扱えます |
| 型ドメイン | 「金額 = `numeric(12,0)`」のように、型に名前を付けて使い回せます |
| DDL の生成 | `CREATE TABLE`、制約、インデックス、コメント、`CREATE VIEW`。コピーとファイルへの保存ができます |
| 図の書き出し | SVG と PNG。全体か、選んだテーブルだけを書き出せます |
| DB からの取り込み | 図にできなかった定義は、一覧で確認できます |
| 比較 | DB、別のファイル、開いたときや最後に保存したときの内容との[違い](docs/usage.md#比べる)を、一覧と図で確認できます |
| 選んで取り入れる | DB や別のファイルとの違いから、選んだものだけを[モデルに反映](docs/usage.md#選んで取り入れる)できます。図の配置や論理名は残ります |
| DB を変える SQL | PostgreSQL の DB をモデルに合わせる SQL を[作れます](docs/commands.md#db-を変える-sql-を作る)。初めは安全な変更だけで、指定すれば、ほかの変更も含められます。DB には流しません |
| コマンド | 設計の検査、DDL の出力、DB や別のファイルとの比較を、画面を開かずに[コマンド](docs/commands.md)で行えます。スクリプトからも使えます。[CI](docs/ci.md) でモデルと DB のずれを見つけられます |
| AI エージェント | エージェントがモデルのファイルを直接編集し、変わったところを図で確かめられます。[エージェント向けの手引き](docs/agents.md)は `kasasagi guide` で出せます |
| 別の DB の下書き | たとえば PostgreSQL のモデルから、MySQL のモデルの下書きを作れます。変えたところは一覧で確認できます |

## 始め方

必要なのは [Node.js](https://nodejs.org/ja/download) だけです。24.15 以上の 24 系か、26 系を使います。版は `node --version` で確かめられます。

```sh
npx kasasagi ~/myapp.kasasagi.json
```

最初の 1 回は、パッケージを入れてよいか聞かれるので、`y` を押します。名前が `kasasagi` であることを確かめてください。似た名前の別のパッケージは、このツールではありません。

ブラウザが開いたら、DB の種類を選んで設計を始めます。ファイルは、最初に保存したときに作られます。ブラウザが開かないときは、ターミナルに出た URL(`http://127.0.0.1:5178/#token=…`)を開いてください。終了するには `Ctrl+C` を押します。

上の画像の例を開くには、例のファイルをダウンロードして渡します。

```sh
curl -fsSLO https://github.com/yhsgw/kasasagi/raw/main/examples/library-views.kasasagi.json
npx kasasagi library-views.kasasagi.json
```

フォルダを渡すと、その中のモデルから選ぶか、名前を付けて新しく作れます。フォルダとファイルは、いくつでも渡せます。

```sh
npx kasasagi ~/proj-a/db ~/proj-b/db
```

よく使うなら、パッケージを入れておくと、どのフォルダからでも `kasasagi` で起動できます。更新と削除のしかたは、[使い方](docs/usage.md#入れる更新する削除する)にあります。

```sh
npm install -g kasasagi
kasasagi ~/myapp.kasasagi.json
```

### 言語

画面とコマンドの文は、日本語と英語で出せます。

- **画面**は、ブラウザの言語に合わせます。左下の「Language / 言語」で変えられます。
- **コマンドと、起動したときのターミナルの文**は、ターミナルの言語の設定(`LC_ALL`、`LC_MESSAGES`、`LANG`)に合わせます。`--lang` か、環境変数 `KASASAGI_LANG` で選べます。`--lang` は、コマンドの名前の後ろに書きます。

```sh
KASASAGI_LANG=ja npx kasasagi ~/myapp.kasasagi.json
npx kasasagi check --lang ja ~/myapp.kasasagi.json
```

日本語と英語のほかの言語のときと、言語の設定がないとき(CI など)は、英語になります。`LC_ALL=C` のときも英語です。

### コンテナで動かす

npm のパッケージは、起動した人の権限で動くので、その人が読めるファイルはプログラムからも読めます。渡したフォルダだけが見えるように切り離したいときは、Docker のコンテナで動かしてください。必要なのは git と Docker です。

```sh
git clone https://github.com/yhsgw/kasasagi.git
cd kasasagi
./kasasagi ~/myapp.kasasagi.json
```

同じ PC の DB につなぐ方法など、使い方の違いは[コンテナで動かす](docs/container.md)に、守れるものの違いは[設計と安全性](docs/design.md#npm-とコンテナの違い)にあります。

## 基本の操作

| したいこと | 操作 |
|---|---|
| テーブルを作る | 左上の「テーブルを追加」を押すか、図で `N` を押す |
| ビューを作る | 左上の「ビューを追加」を押すか、図で `V` を押し、`SELECT` 文を書く |
| テーブルやビューを編集する | 図か一覧で押し、下に開く欄で編集する |
| テーブルやカラムを探す | `Ctrl+K`(macOS は `Cmd+K`)を押し、名前を入力する |
| リレーションを作る | 親のテーブルの右上にある丸を、子のテーブルへドラッグする |
| DDL を作る | 「DDL を作る」を押す |
| 図を画像にする | 「図を書き出す」を押す |
| 既存の DB を図にする | 「DB から取り込む」を押し、接続先を入力するか、ファイルを選ぶ |
| DB や前の内容との違いを見る | 「比べる」を押し、相手を選ぶ |
| DB の変更をモデルに反映する | DB と比べ、一覧で選んで「選んだ N 件を取り入れる」を押す |
| 別のモデルを開く、新しく作る | `Ctrl+O`(macOS は `Cmd+O`)を押し、[開ける範囲](docs/usage.md#開ける範囲)から選ぶか、名前を付ける。別のタブで開く |
| 別名で保存する | 左上のファイル名を押し、「別名で保存…」を選ぶ |
| 保存する | `Ctrl+S`(macOS は `Cmd+S`)。自動保存はしません |

キーの一覧は、図で `?` を押すと表示されます。詳しくは[使い方](docs/usage.md)を見てください。

## 対応環境と制限

| | 確認済み | 未確認 |
|---|---|---|
| OS(npm のパッケージ) | Linux(x86-64)、macOS(Apple Silicon) | Linux(arm64)、macOS(Intel)、Windows |
| OS(コンテナ) | Linux(x86-64)、macOS(Apple Silicon) | Linux(arm64)、macOS(Intel) |
| Node.js(npm のパッケージ) | 24.15 以上の 24 系(Linux)、26 系(Linux、macOS) | 24 系(macOS) |
| ブラウザ | Chromium、Chrome | Safari、Firefox |
| [PostgreSQL](docs/databases/postgresql.md) | 19、18、15 | その他の版、Cloud SQL、Aurora |
| [MySQL](docs/databases/mysql.md) | 9.7、8.4 | その他の新しい版、Cloud SQL、Aurora |
| [MariaDB](docs/databases/mariadb.md) | 12.3、11.8、11.4 | 10.11、その他の新しい版、Amazon RDS |
| [SQLite](docs/databases/sqlite.md) | 3.54、3.51(Node.js に含まれるもの) | その他の版、Cloudflare D1 |
| [BigQuery](docs/databases/bigquery.md)(試験的) | – | 本物の BigQuery |

自動テストは、Chromium を使い、Linux と macOS で動かしています。macOS で動かすのは、npm のパッケージ(Node.js 26 系)の一部のテストです。起動、モデルを開く・作る・保存する操作、ほかでの変更の反映、主なショートカットを確かめています。さらに macOS の Chrome で、次の範囲を手作業で確認しました。

- **npm のパッケージ**(Node.js 26 系): 起動と終了、図の編集、保存、別名で保存、最近使ったファイル、SQLite のファイルの取り込み、`check` コマンド
- **コンテナ**: 起動、図の編集、保存

macOS では、24 系の Node.js と、PostgreSQL、MySQL、MariaDB への接続は、まだ確認できていません。コンテナでは、SQLite のファイルの取り込みも未確認です。

Windows では、npm のパッケージも確認できていません。コンテナの起動スクリプトは、Windows に対応していません。動いた、動かなかったという報告を [Issue](https://github.com/yhsgw/kasasagi/issues/new/choose) で歓迎します。

**macOS では、ほかの利用者が書き込めるフォルダ(共有フォルダや `/tmp` など)に、モデルを置かないでください。** 自分だけが書き込めるフォルダで使ってください。

次のことには対応していません。

- 上の表にない DB
- `ALTER` 文の生成。PostgreSQL だけは作れます(初めは安全な変更だけで、指定すれば、ほかの変更も含められます)
- SQL の実行など、DB への書き込み
- CHECK 制約、トリガー、関数、パーティション(BigQuery のものを除く)
- ビューの `SELECT` 文が正しいかどうかの確認と、マテリアライズドビューのデータの更新
- 1 つのファイルで、複数のスキーマやデータベースを扱うこと
- 複数人での同時編集

細かい制限は[使い方](docs/usage.md#制限と既知の問題)にあります。

## 文書

- [使い方](docs/usage.md): 複数のモデルを開く、新しく作る、別名で保存、編集、キーの一覧、DDL、図の書き出し、DB からの取り込み、比較、起動オプション、更新と削除
- [コンテナで動かす](docs/container.md): Docker で切り離して動かすときの始め方と、使い方の違い
- [コマンド](docs/commands.md): 設計の検査、DDL の出力、DB や別のファイルとの比較、DB をモデルに合わせる SQL
- [AI エージェントと一緒に使う](docs/agents.md): エージェントに手引きを読ませる方法と、気をつけること
- [モデルを編集するための手引き](docs/agent-guide.md): `kasasagi guide` が出す、エージェント向けの手引き
- [誤りの符号](docs/issue-codes.md): `check` などの JSON に出る `code` の一覧
- [止めずに、安全に変える手順](docs/safe-changes.md): 動いている PostgreSQL の表を変えるときの流れと、落とし穴
- [CI の手引き](docs/ci.md): プルリクエストのたびに、モデルと移行の SQL のずれを見つける
- DB ごとの説明: [PostgreSQL](docs/databases/postgresql.md)、[MySQL](docs/databases/mysql.md)、[MariaDB](docs/databases/mariadb.md)、[SQLite と Cloudflare D1](docs/databases/sqlite.md)、[BigQuery](docs/databases/bigquery.md)
- [保存形式](docs/file-format.md): `.kasasagi.json` の仕様
- [設計と安全性](docs/design.md): 全体の構成と、データや接続情報の扱い
- [性能](docs/performance.md): 大きなモデルでの測定結果
- [開発のしかた](docs/development.md): 開発環境、テスト、版の公開
- [言語を増やす手引き](docs/en/translating.md)(英語): 画面、コマンド、文書に、言語を足す
- [変更履歴](CHANGELOG.md): 版ごとに変わったこと

## 貢献と脆弱性の報告

不具合の報告、要望、変更の提案を歓迎します。[貢献のしかた](CONTRIBUTING.md)を見てください。脆弱性は Issue に書かず、[セキュリティ](SECURITY.md)の方法で知らせてください。

## ライセンス

[MIT License](LICENSE) です。依存ライブラリには、それぞれのライセンスが適用されます。npm のパッケージに含めたものの一覧は、パッケージの中の `THIRD-PARTY-LICENSES.md` にあります。
