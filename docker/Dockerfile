# Node.js は最新 LTS。版とダイジェストを固定する(amd64 / arm64 の両方を含む)。
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
ENV HOME=/tmp/home npm_config_cache=/tmp/npm-cache npm_config_update_notifier=false
RUN mkdir -m 1777 /tmp/home

# 配布用のパッケージが動く、いちばん古い Node.js。これより新しい機能を使ってしまったら、気づけるようにする。
# scripts/build-package.ts の engines と packaging/bin/kasasagi.js の下限と、一緒に変える
FROM node:24.15.0-trixie-slim@sha256:291be77873bc04731968cacf82f0fcef17cee8cf200c6b6951e2bcab41560eb7 AS node24
ENV HOME=/tmp/home npm_config_cache=/tmp/npm-cache npm_config_update_notifier=false

# 依存は、ソースの 1 つ上の階層 /work/node_modules に置く。
# Node.js は親の階層も探すので、ソースを /work/app にマウントしても、
# ホスト側に node_modules は現れない。
FROM base AS deps
WORKDIR /work
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts && rm -rf /tmp/npm-cache

# 開発用: ビルド、lint、型検査、単体テスト、開発サーバー
FROM deps AS dev
COPY --from=node24 /usr/local/bin/node /opt/node24/bin/node
ENV PATH=/work/node_modules/.bin:$PATH
WORKDIR /work/app

# package.json のうち Playwright の版だけを取り出す。
# 版が変わったときだけ、次の段階でブラウザを入れ直す。
FROM base AS playwright-version
COPY package.json /tmp/
RUN node -p 'require("/tmp/package.json").devDependencies["@playwright/test"]' > /playwright-version

# 画面テスト用: Chromium を入れてから、依存を重ねる。
# この順にすると、依存を変えてもブラウザを入れ直さずに済む。
FROM base AS browsers
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
COPY --from=playwright-version /playwright-version /playwright-version
RUN npx --yes "playwright@$(cat /playwright-version)" install --with-deps --only-shell chromium \
  && rm -rf /var/lib/apt/lists/* /tmp/npm-cache /tmp/home/.npm

FROM browsers AS e2e
COPY --from=deps /work /work
COPY --from=node24 /usr/local/bin/node /opt/node24/bin/node
ENV PATH=/work/node_modules/.bin:$PATH
WORKDIR /work/app

# 実際に使うイメージの共通部分: 実行に要る依存とソースだけを含む
FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production KASASAGI_IN_CONTAINER=1
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --ignore-scripts && rm -rf /tmp/npm-cache
COPY src/core ./src/core
COPY src/i18n ./src/i18n
COPY src/server ./src/server
USER node

# check、ddl、compare などのコマンド用。画面をビルドしないので、すぐに作れる
FROM runtime AS cli
COPY src/cli ./src/cli
# guide が出す手引き
COPY docs/agent-guide.md ./docs/
COPY docs/en/agent-guide.md ./docs/en/
ENTRYPOINT ["node", "/app/src/cli/main.ts"]

# 配布用の画面をビルドする
FROM deps AS build
WORKDIR /work/app
COPY . .
RUN /work/node_modules/.bin/vite build --configLoader native

# 画面を使うときのイメージ
FROM runtime AS app
COPY --from=build /work/app/dist ./dist
ENTRYPOINT ["node", "/app/src/server/cli.ts"]
