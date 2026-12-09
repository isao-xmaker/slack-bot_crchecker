# Render（または任意の Docker 環境）で動かすためのイメージ。手順は docs/deploy-render.md
# LP の取得に Chromium（ヘッドレスブラウザ）、動画の処理に ffmpeg を使うため、
# Chromium と必要なライブラリが入った Playwright 公式イメージを土台にする。
# タグの版は package.json の playwright と必ず揃える（ずれると Chromium が見つからない）。
FROM mcr.microsoft.com/playwright:v1.63.0-noble

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# 法令・ガイドライン資料（公開資料）とお知らせ。クライアント設定は含めない（Secret Files で渡す）
COPY knowledge ./knowledge
COPY release-notes ./release-notes

CMD ["node", "--env-file-if-exists=.env", "dist/index.js"]
