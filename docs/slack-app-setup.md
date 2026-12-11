# Slack App の設定と権限

## 作成手順

1. https://api.slack.com/apps → **Create New App** → **From a manifest** → ワークスペースを選択
2. `slack/manifest.yml` の内容を貼り付けて作成
3. **Install to Workspace** → Bot User OAuth Token（`xoxb-...`）を `SLACK_BOT_TOKEN` に設定
4. **Basic Information → Signing Secret** を `SLACK_SIGNING_SECRET` に設定
5. Socket Mode の場合: **Basic Information → App-Level Tokens** で `connections:write` 付きトークン（`xapp-...`）を発行し `SLACK_APP_TOKEN` に設定、`SLACK_SOCKET_MODE=true`
6. 審査用チャンネルに Bot を招待（`/invite @yakuji-check`）。チャンネルIDを `SLACK_REVIEW_CHANNEL_IDS` に設定すると、そのチャンネルだけで受け付ける

### App-Level Token のローテーション（`xoxe.xapp-` で始まる場合）

アプリでトークンのローテーションが有効だと、App-Level Token は `xapp-` ではなく **`xoxe.xapp-` で始まり、12時間で失効** します（一度有効にすると元に戻せません）。この場合は次の3つも `.env` に設定してください。Bot が起動時と失効の1時間前に自動で更新します。

| 変数 | 取得場所 |
|---|---|
| `SLACK_APP_REFRESH_TOKEN` | App-Level Token を発行したときに一緒に表示される Refresh Token（`xoxe-1-`）。**発行時に一度しか表示されない**ので必ず控える |
| `SLACK_CLIENT_ID` | **Basic Information → App Credentials** の Client ID |
| `SLACK_CLIENT_SECRET` | 同 Client Secret |

- 更新すると新しい Refresh Token が発行され、古いものは使えなくなります。Bot は最新の値を `data/slack-app-token.json`（本人だけが読める権限、`.gitignore` 済み）に保存し、再起動時はこちらを使います。
- **`data/` を消すと更新できなくなります**（`.env` の Refresh Token は使用済みのため）。その場合は App-Level Token を作り直し、`.env` の `SLACK_APP_TOKEN` と `SLACK_APP_REFRESH_TOKEN` を新しい値にしてください（`.env` の値が変わると自動で新しい値から始め直します）。
- コンテナで動かす場合は `data/` を永続ボリュームにしてください。

### HTTP モード（本番）

`slack/manifest.yml` の `socket_mode_enabled: false` とし、以下2か所に `https://<host>/slack/events` を設定します。

- `settings.event_subscriptions.request_url`
- `settings.interactivity.request_url`

署名検証は Bolt が `SLACK_SIGNING_SECRET` で行います。ヘルスチェックは `GET /healthz`。

## 権限（Bot Token Scopes）

実装している機能に必要な最小限です。

| スコープ | 用途 | 使っている箇所 |
|---|---|---|
| `channels:history` | 公開チャンネルの投稿（審査依頼・修正版）を受け取り、スレッドを読む（前回結果・素材） | `message.channels` イベント、`conversations.replies` |
| `groups:history` | 非公開チャンネルで同上 | `message.groups` イベント、`conversations.replies` |
| `chat:write` | スレッドへの結果返信、受付メッセージの進捗更新、エフェメラル通知 | `chat.postMessage` / `chat.update` / `chat.postEphemeral` |
| `files:read` | 添付画像・動画の取得 | `url_private_download` の取得 |
| `files:write` | 審査レポート（PDF）を結果のスレッドに添付する | `files.getUploadURLExternal` / `files.completeUploadExternal`（`filesUploadV2`） |
| `channels:read` | お知らせ（`release-notes/`）の投稿先として、Bot が参加している公開チャンネルを調べる | `users.conversations` |
| `groups:read` | 同上（非公開チャンネル） | `users.conversations` |

`files:write` は審査レポート（PDF）の添付だけに使います。付けていない場合、審査結果のメッセージはこれまでどおり届き、受付メッセージに「レポートを添付できませんでした」と表示されます（`REPORT_PDF=false` でレポートを止めることもできます）。

`channels:read` / `groups:read` は、お知らせを「Bot が参加しているチャンネル」に流すためのものです。付けていない場合、お知らせは `SLACK_REVIEW_CHANNEL_IDS` と `config/channels.yml` に書いたチャンネルにだけ投稿します。お知らせを投稿済みかどうかは、`channels:history` / `groups:history` でチャンネルの直近の投稿を見て判定します（`conversations.history`）。

### あとから権限を追加するとき

作成済みのアプリに権限を足す場合は、https://api.slack.com/apps → アプリ → **OAuth & Permissions** → **Bot Token Scopes** で追加し、ページ上部に出る **Reinstall to Workspace** を押します。Bot Token（`xoxb-`）は通常変わりませんが、変わった場合は `.env`（Render では Environment）の `SLACK_BOT_TOKEN` を新しい値にしてください。

### 付けていない権限と理由

| スコープ | 理由 |
|---|---|
| `app_mentions:read` | メンションは `message` イベントの本文（`<@BOT>`）で判定するため不要。両方購読すると二重に発火する |
| `commands` | スラッシュコマンドは使わない（依頼はメッセージ、設定は `config/` の YAML）。簡単版への移行で削除 |
| `users:read` | ユーザー名は `<@U...>` 表記で足りる |
| `reactions:write` | 進捗は受付メッセージの更新で表示 |
| `im:history` 等 | DM での依頼は受け付けない（審査履歴をチャンネルで共有するため） |

DM 対応・リアクションでの進捗表示などを加える場合は、そのときに最小限で追加してください。

## イベント・インタラクション

| 種類 | 名前 | 処理 |
|---|---|---|
| Event | `message.channels` / `message.groups` | 新規依頼・区分の後追い指定・再審査の受付（`src/slack/listeners.ts` → `handler.ts`） |
| Action | `finding_feedback` | 指摘ごとのフィードバック（オーバーフローメニュー → `data/feedback.jsonl`） |

## 受付ルール

| 投稿 | 動作 |
|---|---|
| トップレベル投稿にトリガー語（`SLACK_TRIGGER_KEYWORDS`）またはメンション | 新規審査（その投稿のスレッドで返信）。区分が分からなければ聞き返す |
| Bot をメンションして「使い方」「ヘルプ」 | 使い方を返す |
| Bot が関わっていないスレッドでトリガー語・メンション | スレッドの親投稿と今回の投稿の画像・コピーで審査（他の返信は使わない） |
| Bot が関わったスレッドに `区分：` / `商品：` | 条件を指定して審査（聞き返しへの回答） |
| Bot が関わったスレッドに画像／「再審査」「修正版」「再チェック」を含む投稿／メンション | 再審査（前回結果を渡す。コピーだけの修正なら前回画像を再利用） |
| Bot が関わったスレッドでの雑談・Bot が関わっていないスレッドの返信 | 無視（画像や再審査の語がない返信はスレッドも読まない） |
| `SLACK_REVIEW_CHANNEL_IDS` 以外のチャンネル | 無視（空なら Bot が参加している全チャンネル） |
| Bot の投稿、編集・削除イベント | 無視 |

## 対応ファイル

PNG / JPEG / WebP / GIF（実バイトのシグネチャで判定）。上限は `MAX_FILE_SIZE_MB`（既定 7MB、Claude API の画像上限に合わせて 7.5MB まで）、`MAX_FILES_PER_REQUEST`（既定 10 枚、20 枚まで）。動画・PDF・LP は Phase 2。画像は保存せず、審査のたびに Slack から取得します。
