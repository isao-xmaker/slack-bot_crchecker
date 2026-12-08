# アーキテクチャ

## 全体像

```mermaid
flowchart LR
  subgraph Slack
    U[制作担当者] -->|画像+コピー投稿 / メンション| CH[#creative-check]
    U -->|/check-creative| CMD[モーダル]
    CH -->|スレッドに修正版| CH
  end

  subgraph Bot[Bot サーバー Node.js / TypeScript]
    B[Bolt App<br/>Socket Mode or HTTP] --> L[リスナー<br/>message / command / view / action]
    L --> I[IntakeService<br/>受付判定・重複排除・不足情報確認]
    I --> G[ingest<br/>ファイル取得・形式検証]
    I --> Q[ReviewQueue<br/>非同期・同時実行数制御]
    Q --> S[ReviewService]
    S --> E[ReviewEngine]
    S --> N[SlackNotifier]
  end

  subgraph Supabase
    DB[(PostgreSQL)]
    ST[(Storage<br/>非公開バケット)]
  end

  subgraph OpenAI
    R[Responses API<br/>Structured Outputs]
    VS[(Vector Store<br/>法令・ガイドライン)]
  end

  CH -- events --> B
  CMD -- interactivity --> B
  G --> ST
  I --> DB
  S --> DB
  S --> ST
  E --> R
  R --> VS
  N -- chat.postMessage / update --> CH
```

## 処理の流れ

```mermaid
sequenceDiagram
  autonumber
  participant U as 担当者
  participant S as Slack
  participant B as Bot (Bolt)
  participant DB as Supabase
  participant Q as キュー
  participant AI as OpenAI

  U->>S: 画像+「薬事チェックお願いします」
  S->>B: message イベント
  B->>B: 受付判定（チャンネル・トリガー語・メンション・スレッド）
  B->>DB: 重複排除キーを登録（既にあれば終了）
  B->>DB: review_requests 作成・監査ログ
  B->>S: 受付メッセージ（スレッド）
  B->>S: ファイル取得（files.slack.com のみ）
  B->>DB: Storage 保存・review_assets 記録
  alt 商材区分が不明
    B->>S: 不足情報の確認（入力モーダル / 不明のまま審査）
  else 確定
    B->>Q: enqueue
  end
  Q->>DB: status=processing
  Q->>AI: ① 素材の書き起こし
  par ② 5観点を並列
    Q->>AI: 法令（File Search）
    Q->>AI: 表現
    Q->>AI: ビジュアル（画像）
    Q->>AI: 文脈（画像）
    Q->>AI: エビデンス（File Search）
  end
  Q->>AI: ③ 統合
  Q->>Q: ④ ガードレール（総合リスク・判定保留・根拠の確からしさ）
  Q->>DB: review_results / review_findings 保存
  Q->>S: 結果をスレッドに返信
```

## 設計上の判断

| 論点 | 判断 | 理由 |
|---|---|---|
| UI | Slack のみ（Web 画面なし） | 構想どおり。受付・結果・修正・フィードバックを Slack で完結 |
| Slack 接続 | Socket Mode と HTTP の両対応 | 開発・社内運用は公開URL不要の Socket Mode、本番は HTTP（`/slack/events`、署名検証は Bolt） |
| 起動トリガー | `message` イベントに一本化（キーワード or メンション） | `app_mention` と二重発火させない。権限も最小化できる |
| 重複処理 | `slack_event_dedupe` に `msg:<channel>:<ts>` を一意登録 | Slack のリトライや複数インスタンスでも1回だけ受け付ける。加えて `review_requests(channel, message_ts)` に一意制約 |
| 非同期 | Slack には即 ack、審査はプロセス内キュー（p-limit） | 3秒制限を守る。状態は DB に持ち、再起動時に `queued/processing` を再投入 |
| 審査の分割 | 書き起こし → 5観点並列 → 統合 → 機械的ガードレール | 構想の役割分担どおり。並列で待ち時間を抑え、書き起こしを共有して読み違いを減らす |
| 出力形式 | Structured Outputs（Zod → strict JSON Schema） | Slack 表示・DB 保存・精度評価に使える安定した構造 |
| 判定の最終決定 | AI の総合判定を機械ルールで慎重側に補正 | 「high が1つでもあれば高リスク」「区分不明は判定保留」などを AI 任せにしない |
| 機密 | `store: false`、送信承認フラグ、Storage 非公開、RLS で service_role 以外遮断 | 未公開クリエイティブ・クライアント情報の扱い |

## コンポーネント

| パス | 役割 |
|---|---|
| `src/slack/listeners/*` | Bolt のリスナー。ペイロードを解釈して IntakeService 等に渡すだけ |
| `src/slack/intake.ts` | 受付判定（新規／再審査／無視）、受付メッセージ、ファイル取り込み、不足情報確認、キュー投入 |
| `src/ingest/*` | Slack ファイルの取得（SSRF 対策・サイズ上限・シグネチャ検証）と Storage 保存 |
| `src/jobs/reviewService.ts` | 依頼からエンジン入力を組み立て、結果を保存して通知 |
| `src/jobs/queue.ts` | 同時実行数を絞った非同期実行と、再起動時の復旧 |
| `src/review/engine.ts` | 4段階の審査パイプライン |
| `src/review/guardrails.ts` | 総合リスク・判定保留・人の確認要否の機械的な補正 |
| `src/jobs/feedbackService.ts` | 責任者承認と、事例ナレッジへの反映 |
| `src/jobs/maintenance.ts` | 保存期間を過ぎた素材の削除、重複排除キーの掃除 |

## スケールさせるとき

- **複数インスタンス**: 受付の重複排除は DB で担保済み。キューはプロセス内なので、`review_requests` を `FOR UPDATE SKIP LOCKED` で取り出すワーカー、または外部キュー（Supabase Queues / pgmq、Cloud Tasks 等）に置き換える。
- **コスト**: 1依頼あたり 7 回の API 呼び出し（書き起こし1・チェッカー5・統合1）。表現・エビデンスチェッカーを軽量モデルに寄せる、画像の `detail` を下げる等で調整できる（`src/review/prompts/checkers.ts` / `engine.ts`）。
