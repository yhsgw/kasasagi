# Contributing

**English** | [日本語](#貢献のしかた)

Bug reports, requests, reports on whether kasasagi works in your environment, and proposed changes are all welcome.

## Issues

- Use [issues](https://github.com/yhsgw/kasasagi/issues/new/choose) for bugs, requests, and environment reports. You can write in English or Japanese.
- Don't report vulnerabilities in issues. Follow the steps in [Security](SECURITY.md) instead.

## Proposing a change

1. Before you start on a large change, discuss it in an issue.
2. Set up the development environment as described in [Development](docs/development.md) (Japanese).
3. If you change how something behaves, add tests too.
4. Format the code with `./dev format`, make sure `./dev check` passes, and then open a pull request.

Your changes will be released under the [MIT License](LICENSE).

## What to leave out

Don't include passwords, tokens, connection details, or real database definitions in issues, pull requests, or test data. If you need an example, reproduce the problem with made-up tables.

---

# 貢献のしかた

[English](#contributing) | **日本語**

不具合の報告、要望、動作の報告、変更の提案を歓迎します。

## Issue

- 不具合、要望、動作の報告は、[Issue](https://github.com/yhsgw/kasasagi/issues/new/choose) に書いてください。日本語でも英語でも構いません。
- 脆弱性は Issue に書かず、[セキュリティ](SECURITY.md)の方法で知らせてください。

## 変更の提案

1. 大きな変更は、作る前に Issue で相談してください。
2. [開発のしかた](docs/development.md)を見て、開発環境を用意してください。
3. 動作を変えるときは、テストも加えてください。
4. `./dev format` で整形し、`./dev check` が通ることを確かめてから、PR を送ってください。

送っていただいた変更は、[MIT License](LICENSE) で公開されます。

## 書かないでほしいもの

Issue、PR、テストデータに、パスワード、トークン、接続先、実際の DB の定義を含めないでください。例が必要なときは、架空のテーブルで再現してください。
