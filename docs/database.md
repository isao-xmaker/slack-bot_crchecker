# データベース設計（Supabase / PostgreSQL）

定義: `supabase/migrations/`（`20261208000000_init.sql` に続けて、ファイル名順に適用）

## 方針

- **サーバー（service_role）からのみアクセス**。全16テーブルで RLS を有効にし、ポリシーを作らないことで anon / authenticated キーからは読み書きできない。
- ナレッジは **4階層を別テーブル** で管理し、AI に渡すときも区別して提示する（法令／商品情報／クライアント独自ルール／事例）。
- 人のフィードバックは `approval_status='approved'` になるまでナレッジへ反映しない。
- 監査ログは **追記専用**（更新・削除をトリガーで拒否）。
- 素材ファイルは保存期限（`expires_at`）を過ぎると Storage から削除。審査結果・指摘は DB に残る。

## ER 図

```mermaid
erDiagram
  product_categories ||--o{ products : "category_code"
  clients ||--o{ products : ""
  products ||--o{ evidence_documents : ""
  clients ||--o{ client_rules : ""
  products ||--o{ client_rules : "任意"
  clients ||--o{ channel_bindings : "既定値"
  products ||--o{ channel_bindings : "既定値"
  clients ||--o{ creative_cases : ""
  knowledge_documents ||--o| knowledge_documents : "superseded_by"

  review_requests ||--o{ review_assets : ""
  review_requests ||--o{ review_results : ""
  review_results ||--o{ review_findings : ""
  review_requests ||--o| review_requests : "parent_request_id（再審査）"
  review_findings ||--o| review_findings : "previous_finding_id（再審査）"
  review_requests ||--o{ review_feedback : ""
  review_findings ||--o{ review_feedback : "任意"
  clients ||--o{ review_requests : ""
  products ||--o{ review_requests : ""
```

## テーブル

### マスタ

| テーブル | 内容 | 主な列 |
|---|---|---|
| `product_categories` | 商材区分（今後の追加に備えテーブル化） | `code`, `name`, `applicable_rules`（確認すべき法令のヒント） |
| `clients` | クライアント | `name`, `slug`, `is_active` |
| `products` | 商品 | `category_code`, `regulatory_info`（承認・届出等）, `approved_claims`（訴求可能範囲）, `prohibited_claims`, `verified_by/at` |
| `evidence_documents` | エビデンス資料 | `scope`（対象者・条件・成分・数値などの適用範囲）, `valid_from/to` |
| `channel_bindings` | チャンネルの既定値 | `client_id`, `product_id`, `category_code`, `default_media`, `auto_review_enabled` |
| `slack_user_roles` | 権限 | `role`（member / approver / admin）, `client_ids`（空=全クライアント） |

初期データとして商材区分 11 種（健康食品、機能性表示食品、トクホ、栄養機能食品、化粧品、医薬部外品、一般用医薬品、医療機器、医療機関・医療サービス、その他一般、不明）を登録します。

### ナレッジ

| テーブル | 階層 | 内容 |
|---|---|---|
| `knowledge_documents` | 8.1 法令・ガイドライン | メタデータと改廃状態（`status`: draft / active / superseded / repealed）。本文は Claude Files API（`anthropic_file_id`）。`doc_key` で `knowledge/documents.json` と突き合わせ |
| `products` / `evidence_documents` | 8.2 商材・商品 | 上記 |
| `client_rules` | 8.3 クライアント独自ルール | `rule_type`（禁止表現／推奨表現／必須注釈／表記／媒体ルール／合意済み判断）, `keywords`（事前検出用）, `severity`, `status`, `approved_by/at` |
| `creative_cases` | 8.4 表現事例 | `outcome`（承認／差し戻し／修正後承認）, 修正前後, 理由, `approval_status`。**approved のみ審査で参照** |

### 審査

| テーブル | 内容 |
|---|---|
| `review_requests` | 依頼。Slack の位置（channel / thread_ts / message_ts）、依頼者、起動方法、対象（クライアント・商品・区分・媒体）、コピー、`status`、`parent_request_id` と `revision_no`（再審査）、`ack_message_ts`（進捗表示）、`result_message_ts` |
| `review_assets` | 素材。`sha256`, `storage_path`, `expires_at`, `deleted_at` |
| `review_results` | 結果。総合リスク・総評・全体印象・不足情報・再審査サマリ、`model`, `prompt_version`, 参照したナレッジ、各チェッカーの生出力、トークン数、所要時間 |
| `review_findings` | 指摘。リスク、`scope`（個別表現／全体印象）、問題の種類、法的か運用上か、該当箇所・原文・理由・消費者印象・根拠（4階層の区別つき）・不足情報・修正案・人の確認要否、`previous_finding_id` と `resolution_status`（再審査） |
| `review_feedback` | 担当者フィードバック（妥当／過剰判定／見逃し／修正案採用／その他）。`approval_status` と承認者、`applied_to_knowledge_at` |

`review_requests.status` の遷移:

```mermaid
stateDiagram-v2
  [*] --> received
  received --> blocked: 外部AI送信が未承認
  received --> needs_info: 商材区分が不明
  needs_info --> queued: 情報入力 / 不明のまま審査
  received --> queued
  received --> failed: 審査できる素材なし
  queued --> processing
  processing --> completed
  processing --> failed
  processing --> queued: 再起動時の復旧
```

### 運用

| テーブル | 内容 |
|---|---|
| `audit_logs` | 操作・監査ログ（追記専用）。依頼、審査開始／完了／失敗、フィードバック送信／承認／却下、事例登録、素材削除、ナレッジ同期 |
| `slack_event_dedupe` | 重複排除キー。48時間で掃除 |

## 主な制約・インデックス

- `review_requests (slack_channel_id, slack_message_ts)` 一意（同じ投稿から二重に依頼を作らない）
- `review_requests (slack_channel_id, slack_thread_ts, created_at desc)`（スレッド内の最新審査の検索＝再審査判定）
- `review_assets (expires_at) where deleted_at is null`（保存期間の削除）
- `review_feedback (approval_status) where approval_status='pending'`（承認待ち一覧）

## Storage

非公開バケット `review-assets`。パスは `<request_id>/<sha256先頭16桁>.<ext>`。
署名付き URL は発行していない（AI へは base64 で直接送る）。

## 型の自動生成

列を追加したら `supabase gen types typescript` で生成し、`src/db/types.ts` を置き換えると安全です。
