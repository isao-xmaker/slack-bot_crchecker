# 開発ガイド（Claude Code・開発者向け）

このリポジトリの開発・保守は Claude Code で行う。このファイルは Claude Code がセッション開始時に自動で読み込む。

構想: `docs/concept.md` ／ 設計: `docs/*.md` ／ 導入手順: `docs/getting-started.md` ／ 利用者向けの使い方: `docs/usage.md`（依頼の仕方や表示文言を変えたら更新する）。変更前に該当する設計書を読み、設計を変えたら設計書も更新する。

現在は **Slack と Claude API で動く簡単版**（DB なし）。前回の審査結果は Slack のスレッドから読み返し、クライアント情報は `config/` の YAML、法令資料は `knowledge/`（→ Files API）、ログは `data/*.jsonl`。動画は `src/media/`（ffmpeg、音声は任意で OpenAI の文字起こし）、LP は `src/lp/`（Playwright + Chromium）。本番は `Dockerfile`（Render）。

## コマンド

- `npm test` … 単体・結合テスト（外部サービスに接続しない）
- `npm run typecheck` … ソース・スクリプト・テストの型チェック
- `npm run build` … `dist/` へビルド

変更後は必ず `npm run typecheck` と `npm test` を通す。

## 守ること

- **審査の安全側ルールはコードで担保する**（`src/review/guardrails.ts`）。プロンプトだけに頼らない。
  - high が1つでもあれば総合 high、商材区分不明は判定保留、一般知識だけの法的指摘は「裏付けなし」と明示
- **ナレッジの4階層を混ぜない**（法令・ガイドライン／商品情報／クライアントルール／事例）。プロンプトでも `[law_guideline]` 等のタグで区別する。
- **他クライアントの情報をプロンプトに入れない**（審査に使うのは、チャンネルまたは商品から決まった 1 クライアントの設定だけ）。
- **AI の出力やユーザー入力を Slack に出すときは `escapeMrkdwn` を通す。** Block Kit の上限（50ブロック、3000文字）を守る。審査レポート（`src/report/html.ts`）に入れるときは `escapeHtml` を通す。
- AI は Claude API（`src/review/llm.ts`、既定モデルは `CLAUDE_MODEL`）。審査 1 件につき呼び出しは 1 回（`src/review/reviewer.ts`）。プロンプトキャッシュが効くよう、system と法令資料の前に依頼ごとに変わる情報を入れない（`docs/review-engine.md`）。審査素材は Files API にアップロードしない。
- **プロンプトを変えたら `src/review/prompts.ts` の `PROMPT_VERSION` を更新**する（精度評価で版を比較するため）。
- 構造化出力のスキーマ（`src/review/schema.ts`）は出力の形を一定にするため `.optional()` を使わない。AI に送るスキーマ（`ReviewOutputSchema`）には `.nullable()` などの anyOf も使わず、任意の文章項目は「該当しなければ空文字」にして受け取り後に null へ変える（anyOf が増えると Claude API が「compiled grammar is too large」で 400 を返す。`tests/schema.test.ts` が検証）。
- 設定ファイルの項目を変えるときは `src/knowledge/clientConfig.ts` のスキーマ、`config/*.example.yml`（`tests/config.test.ts` が読み込めることを検証）、`docs/knowledge.md` を合わせて更新する。
- Bot の結果メッセージの block_id（`rv_head` / `rv_f_<番号>` など、`src/slack/blocks/result.ts` の `BLOCK`）は再審査で前回結果を読み返す目印。変えるときは `src/slack/thread.ts` も合わせる。
- 外部 URL を取得する処理は `src/lp/netguard.ts`（`guardedFetch`）を通す（`docs/security-operations.md` の SSRF 対策）。LP のブラウザ通信も route で中継して検証している。テスト用の `policy` を本番コードで使わない。
- 利用者に影響する変更（新機能・依頼の仕方の変更）を入れたら、`release-notes/YYYY-MM-DD-<名前>.md` にお知らせを書く（起動時に参加チャンネルへ投稿される。書き方は `release-notes/README.md`）。全チャンネルに出るので、クライアント名などは書かない。
- `render.yaml` を変えると Render の Blueprint が同期され、`value:` で書いた環境変数は画面で変えた値がその値に戻る。運用中に切り替える値（`EXTERNAL_AI_SENDING_APPROVED` など）は `sync: false` にし、`value:` で書かない。
- `package.json` の `playwright` の版を変えたら、`Dockerfile` の `FROM mcr.microsoft.com/playwright:v<版>-noble` も揃える。
- Slack の権限を増やす場合は `slack/manifest.yml` と `docs/slack-app-setup.md` の表を更新し、理由を書く。
- 機密: `.env`、`config/` の実ファイル（`*.example.yml` 以外）、`data/`、クライアント資料、未公開クリエイティブをコミットしない。
