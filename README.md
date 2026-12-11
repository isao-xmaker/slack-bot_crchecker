# 薬事・景表チェック Slack Bot

広告クリエイティブ（画像・動画・コピー・LP）を、薬機法・景品表示法などの観点から **AI が文脈的に一次審査** し、結果を Slack スレッドに返す Bot です。
個々の表現だけでなく、画像・コピー・注釈・CTA を組み合わせた「広告全体から受ける印象」まで確認します。

> ⚠️ AI の出力は一次審査・判断補助です。「リスク低」は適法性を保証しません。最終判断は権限を持つ担当者が行ってください。

構想の原文は [docs/concept.md](docs/concept.md)。本リポジトリは同構想の Phase 1 を **Slack と Claude API だけで動く簡単版** として実装し、動画・LP の審査（Phase 2 の一部）を加えたものです（データベース不要）。

## できること

| 機能 | 内容 |
|---|---|
| 審査依頼 | 審査用チャンネルに画像・動画＋コピーを投稿し「薬事チェックお願いします」と書く（または Bot をメンション）。LP は URL を本文に貼る |
| 動画 | 時刻つきのコマ画像でテロップ・映像を、文字起こし（任意・OpenAI）でナレーションを審査 |
| LP | ヘッドレスブラウザでスマートフォン表示を撮影し、画面と本文テキストを審査。ブラウザの全通信を検証して社内ネットワーク等へのアクセスを防ぐ |
| 条件の指定 | 本文に `区分：化粧品` `商品：○○` と書く。チャンネルごとの既定値も設定できる |
| 不足情報の確認 | 商材区分が分からなければ推測で審査せず、スレッドで聞き返す（`区分：不明` と答えれば判定保留つきで審査） |
| 文脈審査 | 画像内の文字を書き起こしてから、法令／表現／ビジュアル／文脈／エビデンスの5観点で審査（Claude 1回の呼び出し） |
| 修正提案 | 指摘ごとに、訴求意図を保ちながらリスクを下げる代替表現 |
| 対応の分担 | 文脈で判断したリスク（高・中・低）ごとに、修正を推奨／クライアントに判断を委ねる／参考、を示す。クライアント判断の点は、判断してほしいことと「このまま使う場合」のリスク・条件をまとめて表示 |
| 再審査 | 結果スレッドに修正版を投稿すると、前回指摘の解消状況と新たなリスクを確認 |
| ナレッジ参照 | 法令・ガイドライン（PDF 等を Claude Files API に置いて添付）、商品情報・エビデンス、クライアント独自ルール、過去事例（YAML）を区別して参照 |
| 審査レポート | 結果と同じ内容をまとめた PDF（指摘一覧・守り／攻めの表現・全体リライト案など）を結果のスレッドに自動で添付 |
| フィードバック | 指摘ごとに「妥当／過剰判定／修正案を採用」を記録（`data/feedback.jsonl`） |
| 審査ログ | 審査ごとの対象・総合リスク・指摘・トークン使用量を記録（`data/reviews.jsonl`） |

## 審査結果の例（Slack）

```
🔴 総合：リスク高
指摘 3件（🔴高 1・🟡中 1・🟢低 1）｜✏️修正を推奨 1・🤝クライアント判断 1・📝参考（任意） 1｜人による確認：必要
総評 / 広告全体から受ける印象 / 🤝 クライアントにご判断いただきたい点 / 指摘一覧
──────────
🔴 #1 リスク高｜✏️ 修正を推奨｜画像1 上部メインコピー
法令上の懸念 ／ 法的論点 ／ 個別表現
> シミが消える
判断理由：… 消費者印象：…
修正案：• 🛡 守り（対応後 リスク低）：メラニンの生成を抑え、シミ・そばかすを防ぐ  • ⚔️ 攻め …
📚 根拠：医薬品等適正広告基準 …（法令・ガイドライン）  👤 要確認：薬事
                                       [… 妥当／過剰判定／修正案を採用]
```

## 構成

```
Slack ──(Socket Mode / HTTP)──▶ Bot（Node.js / TypeScript）──▶ Claude API
                                   │  config/   クライアント・チャンネル設定（YAML）
                                   │  knowledge/ 法令・ガイドライン（→ Files API）
                                   └▶ data/     審査ログ・フィードバックログ（JSON Lines）
```

前回の審査結果は Slack のスレッドそのものから読み返すため、データベースは使いません。詳細は [docs/architecture.md](docs/architecture.md)。

| 領域 | 技術 |
|---|---|
| Slack 連携 | Slack Bolt for JavaScript v5 |
| バックエンド | Node.js 22+ / TypeScript |
| AI 審査 | Claude API（既定は Opus。`CLAUDE_MODEL` で変更可。構造化出力、プロンプトキャッシュ、拒否時の自動フォールバック） |
| 法令ナレッジ | Claude Files API（現行の資料だけを文書として添付） |
| 設定 | YAML ファイル（審査のたびに読み直すので、編集は再起動不要） |
| 動画 | ffmpeg（コマ・音声の取り出し）、OpenAI 文字起こし API（任意） |
| LP | Playwright + Chromium |
| 本番環境 | Docker（Render の Background Worker） |

## セットアップ

**はじめて動かす方は [docs/getting-started.md](docs/getting-started.md)（導入手順書）を順に進めてください。** 要点は次のとおりです。

1. **Slack App**: `slack/manifest.yml` からアプリを作成し、ワークスペースにインストール → [docs/slack-app-setup.md](docs/slack-app-setup.md)
2. **Claude API**: [Claude Console](https://platform.claude.com/) で API キーを発行し `ANTHROPIC_API_KEY` に設定（自分の PC で試すだけなら `ant auth login` でサインインしてもよい）
3. **環境変数**: `.env.example` を `.env` にコピーして設定
4. **クライアント設定**（任意）: `config/*.example.yml` をコピーして編集 → [docs/knowledge.md](docs/knowledge.md)
5. **法令・ガイドライン**（任意・推奨）: `knowledge/` に資料と一覧を置く → [knowledge/README.md](knowledge/README.md)
6. **起動**

```bash
npm install
```

```bash
npm run dev
```

本番は `npm run build` → `npm start`。Render で動かす場合は [docs/deploy-render.md](docs/deploy-render.md)（HTTP モードの場合は `SLACK_SOCKET_MODE=false` とし、`/slack/events` を公開。ヘルスチェックは `/healthz`）。

> `EXTERNAL_AI_SENDING_APPROVED` は既定で `false` です。未公開クリエイティブやクライアント情報を外部AIへ送ることが契約・社内規程上問題ないと確認できるまで、審査依頼には「実行できません」と返します。

## 使い方

- 審査用チャンネルに Bot を招待（`/invite @yakuji-check`）
- 画像・動画とコピーを投稿し「薬事チェックお願いします」と書く。LP は URL を本文に貼る

```
薬事チェックお願いします
区分：医薬部外品
商品：ホワイトセラム
今だけ半額！シミ対策の薬用美容液
```

- 結果スレッドに修正版（画像・動画・コピー・LP の URL）を投稿 → 再審査。コピーだけ直した場合は前回の画像・動画を使う
- 詳しくは [使い方ガイド](docs/usage.md)
- Bot をメンションして「使い方」と書くと、使い方を返す

## 開発

開発・保守は Claude Code で行います。開発ルールは [CLAUDE.md](CLAUDE.md)（Claude Code が自動で読み込みます）。

```bash
npm test
```

```bash
npm run typecheck
```

テストは外部サービスに接続せず、Slack のスレッドを再現するモックとモック LLM で、受付判定・重複排除・区分の聞き返し・再審査の引き継ぎ・ファイル取得（SSRF / 形式偽装 / サイズ）・Block Kit の上限とエスケープ・ガードレール・設定ファイルの検証・法令資料の同期・Claude API への送り方を検証しています。

```
src/
  config/      環境変数の検証
  knowledge/   商材区分・クライアント設定（YAML）・法令資料（Files API）
  review/      審査（プロンプト・スキーマ・ガードレール・Claude 呼び出し）
  slack/       受付・スレッドの読み取り・画像取得・結果表示・フィードバック
  util/        ログ・テキスト処理・JSON Lines
config/        クライアント・チャンネル設定（*.example.yml だけコミット）
knowledge/     法令・ガイドライン資料と一覧
scripts/       法令資料の同期（確認・旧ファイル削除用）
docs/          設計書
```

## ドキュメント

- [使い方ガイド（Slack で審査を依頼する方へ）](docs/usage.md)
- [導入手順書](docs/getting-started.md)
- [Render で動かす](docs/deploy-render.md)
- [アーキテクチャ](docs/architecture.md)
- [Slack App の設定と権限](docs/slack-app-setup.md)
- [審査エンジン](docs/review-engine.md)
- [ナレッジ管理（設定ファイルの書き方）](docs/knowledge.md)
- [セキュリティ・運用](docs/security-operations.md)
- [ロードマップと精度評価](docs/roadmap.md)
