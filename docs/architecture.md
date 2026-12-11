# アーキテクチャ

## 全体像

```
                        ┌──────────────────────────── Bot（Node.js / TypeScript, 1プロセス）────────────────────────────┐
Slack ─ message イベント ─▶ listeners.ts ─▶ handler.ts（受付判定・重複排除・条件の決定）─▶ 審査キュー（p-limit）
  ▲                                │                    │                                         │
  │                                │ conversations.replies（前回結果・修正版を読む）             ▼
  │                                ▼                    ▼                          files.ts（画像・動画の取得）
  │                          thread.ts            config/*.yml（クライアント・商品・ルール・事例）  │  ├ media/（ffmpeg でコマ・音声）──▶ OpenAI 文字起こし（任意）
  │                                                                                               │  └ lp/（Chromium で LP を撮影。通信は netguard.ts で検証）──▶ LP のサイト
  │                                                                                               ▼
  └──── chat.postMessage / chat.update ◀── blocks/result.ts ◀── guardrails.ts ◀── reviewer.ts ──▶ Claude API
                                                                                     ▲             （Messages）
                                                         knowledge/ ─ lawLibrary.ts ─┘ file_id ──▶ Claude Files API
  └──── filesUploadV2（審査レポート PDF）◀── report/（HTML → Chromium で PDF）◀── 審査結果
  └──── 指摘の「…」メニュー ─▶ feedback.ts ─▶ data/feedback.jsonl        審査ログ ─▶ data/reviews.jsonl
```

外部サービスは **Slack** と **Claude API** です。動画のナレーションを文字起こしする場合だけ **OpenAI API** を使います（`TRANSCRIBE_PROVIDER=openai`）。LP の審査では、利用者が書いた URL のサイトにアクセスします。

## 処理の流れ

### 新規の審査

1. 審査用チャンネルの投稿に、トリガー語（`SLACK_TRIGGER_KEYWORDS`）か Bot へのメンションがあれば依頼として受け付ける
2. 投稿から画像・動画・コピー・LP の URL・`区分：`・`商品：` を取り出す
3. `config/` を読み、チャンネルの既定値と依頼文の指定からクライアント・商品・商材区分・媒体を決める（依頼文 ＞ チャンネル ＞ 商品に登録された区分）
4. 商材区分が分からなければ、審査せずにスレッドで聞き返して終わる
5. 受付メッセージをスレッドに投稿し、審査をキューに入れる（Slack への応答はここまでで返す）
6. 素材を取り込む。画像は Slack から取得。動画は一時ファイルに保存して ffmpeg で時刻つきのコマと音声に分け、音声は文字起こし（任意）。LP は Chromium で開いて縦に分割して撮影し、本文テキストを取得（1件ずつ）
7. Claude に 1回だけ問い合わせる（資料 → 画像・コマ・LP の画面 → 依頼情報（コピー・書き起こし・LP 本文）。詳細は [review-engine.md](review-engine.md)）
8. ガードレールを適用し、結果をスレッドに投稿、審査レポート（PDF）を同じスレッドに添付（`REPORT_PDF`）、受付メッセージを「完了」に更新、`data/reviews.jsonl` に記録

### 区分の後追い・再審査

Bot が関わったスレッドへの返信は、画像付き・「再審査」「修正版」「再チェック」・`区分：`/`商品：` を含むものを依頼として扱います。

1. `conversations.replies` でスレッドを読む
2. Bot が投稿した結果メッセージ（block_id が `rv_` で始まるブロック）を探し、最新のものを「前回の審査結果」とする
3. 素材はスレッド内の利用者の投稿から（Bot が添付したレポートの PDF は素材にしない）、それぞれ最後に出てきたもの（添付ファイル・コピー・LP の URL・区分・商品）を使う。コピーだけ直した場合は前回の画像・動画で審査する。LP は毎回取得し直す
4. 前回結果を Claude に渡し、前回指摘 #1〜#n の解消状況と新たなリスクを判定させる

## 設計上の判断

| 判断 | 理由 |
|---|---|
| データベースを持たない | 前回結果は Slack のスレッドに残っているので、それを読み返せば足りる。運用する外部サービスを増やさない（Slack と Claude、任意で OpenAI の文字起こし） |
| 設定は YAML ファイル | クライアント・商品・ルールは件数が少なく、変更は担当者が行う。差分が見やすく、審査のたびに読み直すので再起動不要 |
| 法令資料は Files API に置く | 大きな PDF を毎回送らずに済み、プロンプトキャッシュも効く。ファイル名に内容のハッシュを入れて照合するので、状態を保存する場所が要らない |
| AI 呼び出しは 1回 | 書き起こし→5観点→統合を1回の思考の中で行わせる。呼び出し回数・費用・待ち時間を抑える |
| 画像は保存しない | Slack に残っている。審査のたびに Slack から取得し、Claude に直接送る。動画も処理が終われば一時ファイルを消す |
| 動画はコマ画像＋書き起こしにする | Claude は動画・音声を直接受け取れない。等間隔のコマ（先頭と末尾を含む）でテロップと映像を、文字起こしでナレーションを渡す |
| LP はブラウザで撮影＋本文 | 実際の見た目（注釈の大きさ・位置）を確認するにはスクリーンショットが必要。長いページの下の方や画像化されていない文字は本文テキストで補う |
| LP の通信はすべて中継して検証 | 利用者が書いた URL を開くため、社内ネットワーク等を読みに行かされない（SSRF）よう、ブラウザの全通信を Node 側で検証してから取得する |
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
| `src/slack/files.ts` / `fileValidation.ts` | 画像・動画の取得と検証（Slack 以外の URL は取得しない、実バイトで形式判定） |
| `src/media/ffmpeg.ts` / `video.ts` / `transcribe.ts` | 動画をコマ画像と音声に分ける、音声の文字起こし（OpenAI） |
| `src/announce/` | 起動時に `release-notes/` のお知らせを参加チャンネルへ投稿（投稿済みかはチャンネルの履歴の block_id `upd_<id>` で判定） |
| `src/lp/urls.ts` / `capture.ts` / `netguard.ts` | 本文から LP の URL を取り出す、Chromium で撮影・本文取得、通信の検証（SSRF 対策） |
| `src/slack/blocks/` | 結果・受付・案内メッセージの Block Kit |
| `src/report/html.ts` / `pdf.ts` | 審査レポート（HTML を組み立て、JavaScript・通信を止めた Chromium で PDF にする）。結果のスレッドに添付 |
| `src/slack/feedback.ts` | 指摘へのフィードバックを記録 |
| `src/knowledge/categories.ts` | 商材区分と `区分：`/`商品：` の読み取り |
| `src/knowledge/clientConfig.ts` | `config/` の読み込みと検証 |
| `src/knowledge/lawLibrary.ts` | 法令資料の一覧と Files API の同期、区分に応じた選択 |
| `src/review/reviewer.ts` | Claude への依頼の組み立てと実行 |
| `src/review/prompts.ts` / `schema.ts` / `guardrails.ts` / `llm.ts` | プロンプト・出力スキーマ・安全側の補正・Claude API 呼び出し |

## 制約とスケール

- **1台で動かす前提**です。重複排除（Slack の再送対策）と審査キューはメモリ上にあります。複数台にする場合は、重複排除を共有ストア（Redis 等）に移してください。
- 再起動すると、実行中・待機中の審査は失われます。利用者はスレッドに「再審査」と書けばやり直せます。
- LP の取得はメモリを多く使うため、同時に 1 件ずつ行います。Render では 2GB のプランが必要です。
- `data/` はローカルファイルです。コンテナで動かす場合は永続ボリュームをマウントするか、ログを外部に送ってください（Render では永続ディスク `/var/data`。[deploy-render.md](deploy-render.md)）。
- 停止の合図（SIGTERM）を受けると、実行中の審査を `SHUTDOWN_GRACE_SECONDS`（既定 20 秒）まで待ち、終わらなかった審査は受付メッセージを「中断」に書き換えてから終了します。
- 審査結果の検索・集計が必要になったら、`data/reviews.jsonl` を表計算や BI ツールに取り込むか、その時点でデータベースを追加してください。
