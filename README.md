# 薬事・景表チェック Slack Bot

広告クリエイティブ（画像＋コピー）を、薬機法・景品表示法などの観点から **AI が文脈的に一次審査** し、結果を Slack スレッドに返す Bot です。
個々の表現だけでなく、画像・コピー・注釈・CTA を組み合わせた「広告全体から受ける印象」まで確認します。

> ⚠️ AI の出力は一次審査・判断補助です。「低リスク」は適法性を保証しません。最終判断は権限を持つ担当者が行ってください。

構想の原文は [docs/concept.md](docs/concept.md)。本リポジトリは同構想の **Phase 1（MVP）** を実装したものです。

## できること（Phase 1）

| 機能 | 内容 |
|---|---|
| 自動審査 | 審査用チャンネルに画像＋コピーを投稿し「薬事チェックお願いします」と書く（または Bot をメンション） |
| コマンド審査 | `/check-creative` でクライアント・商品・商材区分・媒体・審査対象を指定して依頼（画像はモーダルから添付） |
| 不足情報の確認 | 商材区分が不明なら推測で審査せず、Slack 上で入力を求める（「不明のまま審査」も可。その場合は判定保留あり） |
| 文脈審査 | 法令／表現／ビジュアル／文脈／エビデンスの5観点で並列審査し、統合 |
| 修正提案 | 指摘ごとに、訴求意図を保ちながらリスクを下げる代替表現 |
| 再審査 | 結果スレッドに修正版を投稿すると、前回指摘の解消状況と新たなリスクを確認 |
| ナレッジ参照 | 法令・ガイドライン（Claude Files API に登録した現行資料を添付）、商品情報・エビデンス、クライアント独自ルール、過去事例（Supabase）を区別して参照 |
| フィードバック | 指摘ごとに「妥当／過剰判定／修正案採用／コメント」、全体に「見逃し報告」。責任者が承認したものだけを事例ナレッジに反映 |
| 審査履歴・監査 | 依頼・素材・結果・指摘・修正履歴・フィードバック・操作ログを記録（監査ログは追記専用） |

## 審査結果の例（Slack）

```
🔴 総合リスク：高リスク
指摘 3件（🔴1 🟡1 ⚪1 🟢0）｜人による確認：必要
総評 / 広告全体から受ける印象 / 判断に必要な不足情報 / 指摘一覧
──────────
🔴 #1 高リスク｜画像1 上部メインコピー
法令上の懸念 ／ 法的論点 ／ 個別表現
> シミが消える
判断理由：… 消費者印象：…
修正案：• メラニンの生成を抑え、シミ・そばかすを防ぐ
📚 根拠：医薬品等適正広告基準 …（法令・ガイドライン）  👤 要確認：薬事
                                       [… 妥当／過剰判定／修正案を採用／コメント]
```

## 構成

```
Slack ──(Socket Mode / HTTP)──▶ Bolt (Node.js/TS) ──▶ 受付・重複排除 ──▶ 非同期キュー
                                                                         │
           Supabase (Postgres / Storage) ◀──── 審査サービス ◀────────────┘
                                                   │
                                Claude API（構造化出力・Files API）
```

詳細は [docs/architecture.md](docs/architecture.md)。

| 領域 | 技術 |
|---|---|
| Slack 連携 | Slack Bolt for JavaScript v5 |
| バックエンド | Node.js 22+ / TypeScript |
| AI 審査 | Claude API（既定は Opus。`CLAUDE_MODEL` で変更可。構造化出力、プロンプトキャッシュ、拒否時の自動フォールバック） |
| 法令ナレッジ | Claude Files API（`status=active` の資料だけを登録し、法令・エビデンス観点の審査に文書として添付） |
| DB / ファイル | Supabase（PostgreSQL / 非公開 Storage バケット） |

## セットアップ

**はじめて動かす方は [docs/getting-started.md](docs/getting-started.md)（導入手順書）を順に進めてください。** 社内確認から本番運用までの全ステップ、確認方法、困ったときの対処をまとめています。以下は要点のみです。

1. **Supabase**: プロジェクトを作成し、`supabase/migrations/` の SQL をファイル名順に実行（SQL Editor または `supabase db push`）。必要に応じて `supabase/seed.example.sql` を参考に初期データを登録
2. **Slack App**: `slack/manifest.yml` からアプリを作成し、ワークスペースにインストール → [docs/slack-app-setup.md](docs/slack-app-setup.md)
3. **Claude API**: [Claude Console](https://platform.claude.com/) で API キーを発行し `ANTHROPIC_API_KEY` に設定（ローカル開発だけなら `ant auth login` でサインインしてもよい）。法令・ガイドラインを使う場合は `knowledge/` の手順で同期 → [knowledge/README.md](knowledge/README.md)
4. **環境変数**: `.env.example` を `.env` にコピーして設定
5. **起動**

```bash
npm install
```

```bash
npm run dev
```

本番は `npm run build` → `npm start`（HTTP モードの場合は `SLACK_SOCKET_MODE=false` とし、`/slack/events` を公開。ヘルスチェックは `/healthz`）。

> `EXTERNAL_AI_SENDING_APPROVED` は既定で `false` です。未公開クリエイティブやクライアント情報を外部AIへ送ることが契約・社内規程上問題ないと確認できるまで、審査依頼は受け付けても AI 審査は実行しません。

## 使い方

- 審査用チャンネルに Bot を招待（`/invite @yakuji-check`）
- 画像とコピーを投稿し「薬事チェックお願いします」と書く、または `/check-creative`
- 結果スレッドに修正版を投稿 → 再審査
- `/check-creative help` … 使い方 ／ `/check-creative pending` … 承認待ちフィードバック（責任者のみ）

チャンネルごとの既定値（クライアント・商品・商材区分・媒体）は `channel_bindings` に登録します。

## 開発

開発・保守は Claude Code で行います。開発ルールは [CLAUDE.md](CLAUDE.md)（Claude Code が自動で読み込みます）。

```bash
npm test
```

```bash
npm run typecheck
```

テストは外部サービスに接続せず、インメモリの Store とモック LLM で、受付判定・重複排除・判定保留・再審査の引き継ぎ・ファイル検証（SSRF / 形式偽装 / サイズ）・Block Kit の上限・フィードバック承認・Bolt への配線・構造化出力のスキーマ変換・法令資料の添付先とキャッシュ配置を検証しています。

```
src/
  config/      環境変数の検証
  db/          Supabase アクセス（Store インターフェース）
  ingest/      Slack ファイル取得・形式検証・Storage 保存
  review/      審査エンジン（プロンプト・スキーマ・ガードレール）
  jobs/        審査実行・非同期キュー・保存期間の削除・フィードバック承認
  slack/       Bolt アプリ・リスナー・Block Kit・モーダル
supabase/      マイグレーション・シード例
knowledge/     法令・ガイドラインの同期定義
docs/          設計書
```

## ドキュメント

- [アーキテクチャ](docs/architecture.md)
- [Slack App の設定と権限](docs/slack-app-setup.md)
- [データベース設計](docs/database.md)
- [審査エンジン](docs/review-engine.md)
- [ナレッジ管理](docs/knowledge.md)
- [セキュリティ・運用](docs/security-operations.md)
- [ロードマップと精度評価](docs/roadmap.md)
