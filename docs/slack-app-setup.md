# Slack App の設定と権限

## 作成手順

1. https://api.slack.com/apps → **Create New App** → **From a manifest** → ワークスペースを選択
2. `slack/manifest.yml` の内容を貼り付けて作成
3. **Install to Workspace** → Bot User OAuth Token（`xoxb-...`）を `SLACK_BOT_TOKEN` に設定
4. **Basic Information → Signing Secret** を `SLACK_SIGNING_SECRET` に設定
5. Socket Mode の場合: **Basic Information → App-Level Tokens** で `connections:write` 付きトークン（`xapp-...`）を発行し `SLACK_APP_TOKEN` に設定、`SLACK_SOCKET_MODE=true`
6. 審査用チャンネルに Bot を招待（`/invite @yakuji-check`）。チャンネルIDを `SLACK_REVIEW_CHANNEL_IDS` に設定すると、そのチャンネルだけで受け付ける

### HTTP モード（本番）

`slack/manifest.yml` の `socket_mode_enabled: false` とし、以下3か所に `https://<host>/slack/events` を設定します。

- `features.slash_commands[].url`
- `settings.event_subscriptions.request_url`
- `settings.interactivity.request_url`

署名検証は Bolt が `SLACK_SIGNING_SECRET` で行います。ヘルスチェックは `GET /healthz`。

## 権限（Bot Token Scopes）

MVP で実装している機能に必要な最小限です。

| スコープ | 用途 | 使っている箇所 |
|---|---|---|
| `channels:history` | 公開チャンネルの投稿（審査依頼・修正版）を受け取る | `message.channels` イベント |
| `groups:history` | 非公開チャンネルの投稿を受け取る | `message.groups` イベント |
| `chat:write` | スレッドへの結果返信、受付メッセージの進捗更新、エフェメラル通知 | `chat.postMessage` / `chat.update` / `chat.postEphemeral` |
| `commands` | `/check-creative` | スラッシュコマンド |
| `files:read` | 添付画像の取得 | `url_private_download` の取得 |

### 付けていない権限と理由

| スコープ | 理由 |
|---|---|
| `app_mentions:read` | メンションは `message` イベントの本文（`<@BOT>`）で判定するため不要。両方購読すると二重に発火する |
| `files:write` | 画像をスレッドに再アップロードしない。モーダル依頼時は親メッセージにファイル名ではなく対象情報を表示 |
| `users:read` / `channels:read` | ユーザー名・チャンネル名は `<@U...>` 表記で足りる |
| `reactions:write` | 進捗は受付メッセージの更新で表示 |
| `im:history` 等 | DM での依頼は受け付けない（審査履歴をチャンネルで共有するため） |

DM 対応・リアクションでの進捗表示などを加える場合は、そのときに最小限で追加してください。

## イベント・インタラクション

| 種類 | 名前 | 処理 |
|---|---|---|
| Event | `message.channels` / `message.groups` | 新規依頼・再審査の受付（`src/slack/listeners/message.ts`） |
| Command | `/check-creative` | 依頼モーダル、`help`、`pending`（`src/slack/listeners/command.ts`） |
| View | `review_request_modal` | 依頼モーダル送信 |
| View | `review_feedback_modal` | コメント・見逃し報告 |
| Action | `finding_feedback` | 指摘ごとのフィードバック（オーバーフローメニュー） |
| Action | `report_missed` | 見逃し・コメント報告モーダルを開く |
| Action | `open_request_modal` / `proceed_without_category` | 不足情報の入力 / 区分不明のまま審査 |
| Action | `feedback_approve` / `feedback_reject` | 責任者の承認・却下 |

## 受付ルール

| 投稿 | 動作 |
|---|---|
| トップレベル投稿にトリガー語（`SLACK_TRIGGER_KEYWORDS`）またはメンション | 新規審査（その投稿のスレッドで返信） |
| 審査済みスレッドに画像を投稿／「再審査」「修正版」を含む投稿／メンション | 再審査（前回の条件を引き継ぐ。コピーだけの修正なら前回画像を再利用） |
| 審査済みスレッドでの雑談 | 無視 |
| `channel_bindings.auto_review_enabled=false` のチャンネルでのトリガー語 | 無視（メンション・コマンドは受け付ける） |
| Bot の投稿、編集・削除イベント | 無視 |

## 対応ファイル

PNG / JPEG / WebP / GIF（実バイトのシグネチャで判定）。上限は `MAX_FILE_SIZE_MB`（既定 7MB、Claude API の画像上限に合わせて 7.5MB まで）、`MAX_FILES_PER_REQUEST`（既定 10 枚、20 枚まで）。動画・PDF・LP は Phase 2。
