# 開発ガイド（Claude Code・開発者向け）

このリポジトリの開発・保守は Claude Code で行う。このファイルは Claude Code がセッション開始時に自動で読み込む。

構想: `docs/concept.md` ／ 設計: `docs/*.md` ／ 導入手順: `docs/getting-started.md`。変更前に該当する設計書を読み、設計を変えたら設計書も更新する。

## コマンド

- `npm test` … 単体・結合テスト（外部サービスに接続しない）
- `npm run typecheck` … ソース・スクリプト・テストの型チェック
- `npm run build` … `dist/` へビルド

変更後は必ず `npm run typecheck` と `npm test` を通す。

## 守ること

- **審査の安全側ルールはコードで担保する**（`src/review/guardrails.ts`）。プロンプトだけに頼らない。
  - high が1つでもあれば総合 high、商材区分不明は判定保留、一般知識だけの法的指摘は「裏付けなし」と明示
- **ナレッジの4階層を混ぜない**（法令・ガイドライン／商品情報／クライアントルール／事例）。プロンプトでも `[law_guideline]` 等のタグで区別する。
- **他クライアントの情報をプロンプトに入れない**（ルール・事例・商品はクライアントで絞り込む）。
- **AI の出力やユーザー入力を Slack に出すときは `escapeMrkdwn` を通す。** Block Kit の上限（50ブロック、3000文字）を守る。
- AI は Claude API（`src/review/llm.ts`、既定モデルは `CLAUDE_MODEL`）。プロンプトキャッシュが効くよう、system と法令資料の前に依頼ごとに変わる情報を入れない（`docs/review-engine.md`）。審査素材は Files API にアップロードしない。
- **プロンプトを変えたら `src/review/prompts/common.ts` の `PROMPT_VERSION` を更新**する（精度評価で版を比較するため）。
- 構造化出力のスキーマ（`src/review/schema.ts`）は出力の形を一定にするため、任意項目は `.optional()` ではなく `.nullable()` にする（`tests/schema.test.ts` が検証）。
- DB を変えるときは `supabase/migrations/` に新しいマイグレーションを追加し（既存ファイルは編集しない）、`src/db/types.ts`・`tests/helpers/memoryStore.ts` も合わせる。新しいテーブルは RLS を有効にする。
- 外部 URL を取得する処理を追加する場合は `docs/security-operations.md` の SSRF 対策に従う。
- Slack の権限を増やす場合は `slack/manifest.yml` と `docs/slack-app-setup.md` の表を更新し、理由を書く。
- 機密: `.env`、クライアント資料、未公開クリエイティブをコミットしない。
