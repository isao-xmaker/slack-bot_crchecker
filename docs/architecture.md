# アーキテクチャ

## 全体像

```
                        ┌──────────────────────────── Bot（Node.js / TypeScript, 1プロセス）────────────────────────────┐
Slack ─ message イベント ─▶ listeners.ts ─▶ handler.ts（受付判定・重複排除・条件の決定）─▶ 審査キュー（p-limit）
  ▲                                │                    │                                         │
  │                                │ conversations.replies（前回結果・修正版を読む）             ▼
  │                                ▼                    ▼                                  files.ts（画像取得）
  │                          thread.ts            config/*.yml（クライアント・商品・ルール・事例）  │
  │                                                                                               ▼
  └──── chat.postMessage / chat.update ◀── blocks/result.ts ◀── guardrails.ts ◀── reviewer.ts ──▶ Claude API
                                                                                     ▲             （Messages）
                                                         knowledge/ ─ lawLibrary.ts ─┘ file_id ──▶ Claude Files API
  └──── 指摘の「…」メニュー ─▶ feedback.ts ─▶ data/feedback.jsonl        審査ログ ─▶ data/reviews.jsonl
```

外部サービスは **Slack** と **Claude API** の2つだけです。

## 処理の流れ

### 新規の審査

1. 審査用チャンネルの投稿に、トリガー語（`SLACK_TRIGGER_KEYWORDS`）か Bot へのメンションがあれば依頼として受け付ける
2. 投稿から画像・コピー・`区分：`・`商品：` を取り出す
3. `config/` を読み、チャンネルの既定値と依頼文の指定からクライアント・商品・商材区分・媒体を決める（依頼文 ＞ チャンネル ＞ 商品に登録された区分）
4. 商材区分が分からなければ、審査せずにスレッドで聞き返して終わる
5. 受付メッセージをスレッドに投稿し、審査をキューに入れる（Slack への応答はここまでで返す）
6. 画像を Slack から取得し、Claude に 1回だけ問い合わせる（資料 → 画像 → 依頼情報。詳細は [review-engine.md](review-engine.md)）
7. ガードレールを適用し、結果をスレッドに投稿、受付メッセージを「完了」に更新、`data/reviews.jsonl` に記録

### 区分の後追い・再審査

Bot が関わったスレッドへの返信は、画像付き・「再審査」「修正版」「再チェック」・`区分：`/`商品：` を含むものを依頼として扱います。

1. `conversations.replies` でスレッドを読む
2. Bot が投稿した結果メッセージ（block_id が `rv_` で始まるブロック）を探し、最新のものを「前回の審査結果」とする
3. 素材はスレッド内の利用者の投稿から、それぞれ最後に出てきたもの（画像・コピー・区分・商品）を使う。コピーだけ直した場合は前回の画像で審査する
4. 前回結果を Claude に渡し、前回指摘 #1〜#n の解消状況と新たなリスクを判定させる

## 設計上の判断

| 判断 | 理由 |
|---|---|
| データベースを持たない | 前回結果は Slack のスレッドに残っているので、それを読み返せば足りる。運用する外部サービスを Slack と Claude だけにする |
| 設定は YAML ファイル | クライアント・商品・ルールは件数が少なく、変更は担当者が行う。差分が見やすく、審査のたびに読み直すので再起動不要 |
| 法令資料は Files API に置く | 大きな PDF を毎回送らずに済み、プロンプトキャッシュも効く。ファイル名に内容のハッシュを入れて照合するので、状態を保存する場所が要らない |
| AI 呼び出しは 1回 | 書き起こし→5観点→統合を1回の思考の中で行わせる。呼び出し回数・費用・待ち時間を抑える |
| 画像は保存しない | Slack に残っている。審査のたびに Slack から取得し、Claude に直接送る |
| 安全側のルールはコードで | 「high が1つでもあれば総合 high」「区分不明は判定保留」「一般知識だけの法的指摘は裏付けなし」「禁止キーワードの見落とし補完」は `guardrails.ts` で必ず適用する |
| 受付は即応答、審査はバックグラウンド | Slack は 3秒以内の応答を求める。審査は 1〜3 分かかるため、受付メッセージを先に出して後から更新する |

## コンポーネント

| ファイル | 役割 |
|---|---|
| `src/index.ts` | 起動（環境変数・設定の検証 → Slack 認証 → 法令資料の同期 → 待ち受け） |
| `src/slack/appToken.ts` | 12時間で失効する App-Level Token（`xoxe.xapp-`）の自動更新 |
| `src/slack/listeners.ts` | Slack イベントの登録（message、フィードバックの action） |
| `src/slack/handler.ts` | 受付判定、条件の決定、受付メッセージ、審査の実行と結果投稿 |
| `src/slack/thread.ts` | スレッドから前回結果・素材・指定を取り出す |
| `src/slack/files.ts` / `fileValidation.ts` | 画像の取得と検証（Slack 以外の URL は取得しない、実バイトで形式判定） |
| `src/slack/blocks/` | 結果・受付・案内メッセージの Block Kit |
| `src/slack/feedback.ts` | 指摘へのフィードバックを記録 |
| `src/knowledge/categories.ts` | 商材区分と `区分：`/`商品：` の読み取り |
| `src/knowledge/clientConfig.ts` | `config/` の読み込みと検証 |
| `src/knowledge/lawLibrary.ts` | 法令資料の一覧と Files API の同期、区分に応じた選択 |
| `src/review/reviewer.ts` | Claude への依頼の組み立てと実行 |
| `src/review/prompts.ts` / `schema.ts` / `guardrails.ts` / `llm.ts` | プロンプト・出力スキーマ・安全側の補正・Claude API 呼び出し |

## 制約とスケール

- **1台で動かす前提**です。重複排除（Slack の再送対策）と審査キューはメモリ上にあります。複数台にする場合は、重複排除を共有ストア（Redis 等）に移してください。
- 再起動すると、実行中・待機中の審査は失われます。利用者はスレッドに「再審査」と書けばやり直せます。
- `data/` はローカルファイルです。コンテナで動かす場合は永続ボリュームをマウントするか、ログを外部に送ってください（Render では永続ディスク `/var/data`。[deploy-render.md](deploy-render.md)）。
- 停止の合図（SIGTERM）を受けると、実行中の審査を `SHUTDOWN_GRACE_SECONDS`（既定 20 秒）まで待ち、終わらなかった審査は受付メッセージを「中断」に書き換えてから終了します。
- 審査結果の検索・集計が必要になったら、`data/reviews.jsonl` を表計算や BI ツールに取り込むか、その時点でデータベースを追加してください。
