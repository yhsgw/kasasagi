# Security

**English** | [日本語](#セキュリティ)

## Reporting a vulnerability

If you find a vulnerability, don't describe it in a public issue or pull request. Report it through GitHub's [private vulnerability reporting](https://github.com/yhsgw/kasasagi/security/advisories/new). You can write in English or Japanese.

Include the steps to reproduce it, its impact, and the version you tested (`kasasagi --version`). Don't include real passwords, tokens, or database definitions.

If you run kasasagi in a container, give the commit instead of the version.

Only the latest published version and `main` receive fixes, and each fix is released as a new version. Before you report a problem, check that it also happens in the latest version.

## Scope

The following kinds of problems are in scope. For details of what kasasagi aims to protect, see [Design and security](docs/design.md#安全性) (Japanese).

- **Local server**: being able to operate it from another computer or another website, or to bypass the token or the `Host` / `Origin` checks
- **Connection details**: passwords and similar data being left in files, logs, the screen, or the browser's storage
- **Files**: being able to read or write files outside the folders that can be opened, or files that aren't models, or to find out that other files exist
- **Crafted data**: scripts or other code being run when a model file or database definitions are read
- **Startup scripts**: `./kasasagi` or `./dev` running unintended commands or granting more permissions than necessary
- **CI and releases**: being able to gain repository permissions or secrets, for example through a pull request, or to publish the npm package without approval

Report a vulnerability in a dependency here if it can be exploited through kasasagi. Otherwise, report it to that library.

---

# セキュリティ

[English](#security) | **日本語**

## 脆弱性の報告

脆弱性を見つけたときは、公開の Issue や PR には書かず、GitHub の[非公開の報告](https://github.com/yhsgw/kasasagi/security/advisories/new)から知らせてください。日本語でも英語でも構いません。

報告には、再現の手順、影響、確認した版(`kasasagi --version`)を書いてください。実際のパスワード、トークン、DB の定義は含めないでください。

コンテナで動かしているときは、版の代わりにコミットを書いてください。

修正するのは、公開した最新の版と `main` だけです。直したときは、新しい版を出します。報告の前に、最新の版でも起きるかどうかを確かめてください。

## 対象

次のような問題が対象です。守ろうとしていることの詳細は、[設計と安全性](docs/design.md#安全性)を見てください。

- **ローカルサーバー**: 他の PC や他の Web サイトから操作できる問題。トークンや `Host` / `Origin` の確認を回避できる問題
- **接続情報**: パスワードなどが、ファイル、ログ、画面、ブラウザの保存領域に残る問題
- **ファイル**: 開ける範囲の外にあるファイルや、モデルでないファイルを読み書きできる問題。ほかのファイルがあることが分かる問題
- **細工されたデータ**: モデルのファイルや DB の定義を読み込むと、スクリプトなどが実行される問題
- **起動スクリプト**: `./kasasagi` や `./dev` で、意図しないコマンドが実行される問題や、必要以上の権限を与える問題
- **CI と公開**: PR などから、リポジトリの権限や秘密情報を得られる問題。承認を経ずに npm のパッケージを公開できる問題

依存ライブラリの脆弱性は、kasasagi を通して悪用できるときに報告してください。それ以外は、そのライブラリに報告してください。
