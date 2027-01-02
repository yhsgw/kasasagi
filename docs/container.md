# コンテナで動かす

[English](en/container.md) | **日本語**

Docker のコンテナの中で動かすと、kasasagi が読み書きできるのは、起動のときに渡したフォルダなどに限られます。ファイル全体から切り離して使いたいときに選んでください。守れるものの違いは、[設計と安全性](design.md#npm-とコンテナの違い)にあります。

画面とコマンドの使い方は、npm のパッケージと同じです。[使い方](usage.md)と[コマンド](commands.md)の `kasasagi` を、`./kasasagi` に読み替えてください。違うところを、このページにまとめます。

## 始め方

必要なのは git と Docker です。Linux では Docker Engine、macOS では Docker Desktop などを使います。Node.js は要りません。

```sh
git clone https://github.com/yhsgw/kasasagi.git
cd kasasagi
./kasasagi examples/library-views.kasasagi.json
```

最初の 1 回はイメージを作るので、数分かかることがあります。`check` などのコマンドも、最初の 1 回はコマンド用のイメージを作ります。

## どこからでも起動する

`PATH` に入っているフォルダに、`kasasagi` へのリンクを置きます。

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/kasasagi" ~/.local/bin/kasasagi   # clone したフォルダで実行します
```

`~/.local/bin` が `PATH` に入っていれば、どのフォルダからでも `kasasagi myapp.kasasagi.json` で起動できます。`kasasagi` のファイルだけを写すと動きません。リンクにしてください。npm でも入れていると、`PATH` で先にあるほうが動きます。

## npm のパッケージとの違い

| | コンテナ | npm のパッケージ |
|---|---|---|
| 画面から開けるファイル | 渡したフォルダと、渡したファイルのあるフォルダの中だけ | 左のものと、ホームのフォルダの中 |
| 最近使ったファイル | 残さず、画面にも出ない | 画面に出る |
| [保存していない編集の控え](usage.md#保存していない編集を戻す) | メモリにだけ置く。コンテナを止めると消える | 本人だけが読めるファイルに置く |
| 同じ PC の DB | [指定が要る](#localhost-の-db) | そのまま接続できる |
| CA 証明書と `~/.pgpass` | 読み取り専用でコンテナに渡す | そのまま読む |
| `--version` | 使えない。版は `git log -1` のコミットで確かめる | 使える |

ホームのフォルダを渡すと、ホーム全体がコンテナから見えるようになります。起動のときに知らせます。使うフォルダだけを渡すことを勧めます。

フォルダの中のリンクのうち、`/` から始まる場所を指すものは、範囲の中を指していても一覧に出ません。先のファイルかフォルダを渡してください。

ほかのフォルダのモデルを開くには、別のターミナルで、そのフォルダを渡して起動します。ポートは自動で分かれます。起動し直したあとに編集を保存するときも、そのモデルがあるフォルダを渡してください。

## localhost の DB

コンテナの中からは、そのままでは同じ PC の DB に接続できません。

- **Linux**: `--local-db` を付けて起動し、ホストに `localhost` を指定します。コンテナが、kasasagi を動かしている PC のネットワークを直接使うようになるので、必要なときだけ付けてください。
- **macOS**: オプションを付けずに起動し、ホストに `host.docker.internal` を指定します。

`compare --db`、`alter --db`、`import --db` も同じです。環境変数の値は次のようにします。

```sh
PGHOST=localhost ./kasasagi compare myapp.kasasagi.json --db --local-db   # Linux
PGHOST=host.docker.internal ./kasasagi compare myapp.kasasagi.json --db   # macOS
```

## 更新と削除

新しい版にするには、`git pull` のあとに起動し直します。使うのをやめるときは、フォルダ、Docker イメージ `kasasagi:local` と `kasasagi-cli:local`、置いていれば `PATH` のリンクを消します。

CI で使う手順は、[CI の手引き](ci.md#コンテナで動かす)にあります。
