# Render で動かす

Mac で動かしていた Bot を、[Render](https://render.com/) のサーバーに移して 24 時間動かす手順です。設定はリポジトリの `render.yaml` に書いてあります。

## 構成と費用

| 項目 | 内容 |
|---|---|
| サービスの種類 | Background Worker（Socket Mode なので公開 URL は不要） |
| 動かし方 | Docker（リポジトリの `Dockerfile`。LP・審査レポート（PDF）用の Chromium と動画用の ffmpeg が入ったイメージ） |
| プラン | 1 CPU / 2GB（`1c-2g`、月 $25）。LP を開くブラウザがメモリを使うため、512MB のプランでは足りません |
| 永続ディスク | 1GB（月 $0.25）。`/var/data` に審査ログ・フィードバックログ・自動更新した Slack のトークンを保存 |
| クライアント設定 | Render の **Secret Files**（リポジトリには入れない） |
| 法令資料 | リポジトリの `knowledge/`（公開資料なのでコミットしてよい） |

ほかに、Render のワークスペースのプラン（Hobby は $0）がかかります。料金は変わることがあるので、Render の料金ページで確認してください。

> **このリポジトリは公開（public）設定です。** `.env`・`config/` の実ファイル・`data/` は絶対にコミットしないでください（`.gitignore` 済み）。トークンやクライアント情報は、Render の画面（Environment / Secret Files）にだけ入力します。

## 注意：Mac と Render で同時に動かさない

- 同じ投稿に2回返信してしまいます
- Slack のトークンの自動更新が取り合いになり、片方が起動できなくなります（Refresh Token は一度使うと無効になるため）

移行するときは、**先に Mac の Bot を止めてください**（`npm run dev` のターミナルで `Ctrl + C`、pm2 を使っている場合は `npx pm2 stop crcheck`）。

---

## STEP 1: Render 用の App-Level Token を発行する

Mac で使っていたトークンは、Mac の `data/` に保存された値で更新が続いているため、Render では使えません。Render 用に作り直します。

1. https://api.slack.com/apps でアプリを開く
2. **Basic Information** → **App-Level Tokens** で、今あるトークンを **Revoke** する
3. **Generate Token and Scopes** → スコープ `connections:write` → **Generate**
4. 表示された2つの値を控える（**Refresh Token は一度しか表示されません**）
   - `xoxe.xapp-1-…` → `SLACK_APP_TOKEN`
   - `xoxe-1-…` → `SLACK_APP_REFRESH_TOKEN`

その他の値（Bot トークン、Signing Secret、Client ID / Secret、Claude の API キー、チャンネルID）は、Mac の `.env` と同じものを使えます。

## STEP 2: Render でサービスを作る

1. https://dashboard.render.com にサインインし、GitHub アカウントを連携する（リポジトリ `isao-xmaker/slack-bot_crchecker` へのアクセスを許可）
2. 支払い方法を登録する（永続ディスクは有料プランのみ）
3. **New** → **Blueprint** を選ぶ
4. リポジトリ `slack-bot_crchecker` を選び、ブランチ `claude/great-clarke-7pcwi2` を指定する
5. `render.yaml` が読み込まれ、`creative-compliance-bot`（Background Worker）が表示される
6. 入力を求められる値を入れる

| 変数 | 値 |
|---|---|
| `SLACK_BOT_TOKEN` | Mac の `.env` と同じ |
| `SLACK_SIGNING_SECRET` | Mac の `.env` と同じ |
| `SLACK_APP_TOKEN` | **STEP 1 で作った新しい値**（`xoxe.xapp-1-…`） |
| `SLACK_APP_REFRESH_TOKEN` | **STEP 1 で作った新しい値**（`xoxe-1-…`） |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | Mac の `.env` と同じ |
| `ANTHROPIC_API_KEY` | Mac の `.env` と同じ（本番用に別のキーを発行するのがおすすめ） |
| `SLACK_REVIEW_CHANNEL_IDS` | 審査を受け付けるチャンネルID（空欄なら Bot が参加している全チャンネル） |
| `OPENAI_API_KEY` | 動画のナレーションを文字起こしする場合だけ（空欄でよい。STEP 6） |
| `EXTERNAL_AI_SENDING_APPROVED` | `false`（社内確認が済んだら STEP 5 で `true` にする。空欄も `false` 扱い） |
| `TRANSCRIBE_PROVIDER` | `none`（STEP 6 で `openai` にする。空欄も `none` 扱い） |

7. **Apply**（または **Deploy Blueprint**）を押す

初回のビルドは、Docker イメージ（約 1GB）を作るため 5〜10 分ほどかかります。

> ここで入力を求められるのは、最初に作るときだけです。あとで値を変えるときは、サービスの **Environment** 画面で変更します。

## STEP 3: 起動を確認する

サービスの **Logs** 画面に次の表示が出れば成功です。

```
Slack app-level token refreshed
⚡️ creative compliance bot started
```

起動ログの `video` と `lp` が `on` になっていれば、動画と LP も審査できます。

Slack の試験用チャンネルで、Bot をメンションして「使い方」と投稿し、返信が来ることを確認してください。

## STEP 4: クライアント設定を置く（Secret Files）

Mac の `config/` に設定ファイルを作っている場合は、Render に移します。Secret Files はフォルダを作れないため、**クライアントのファイル名を `client-<id>.yml` にします**。

| Mac のファイル | Render の Secret Files のファイル名 |
|---|---|
| `config/channels.yml` | `channels.yml` |
| `config/clients/sample.yml` | `client-sample.yml` |
| `config/clients/abc.yml` | `client-abc.yml` |

1. サービスの **Environment** 画面 → **Secret Files** → **Add Secret File**
2. File name にファイル名、Contents にファイルの中身を貼り付ける
3. **Save and deploy** を押す（Secret Files の変更は、デプロイし直したときに反映されます）

Logs に `config loaded` と、登録したクライアント数が出れば読み込めています。書き方に誤りがあれば、ここにエラーが表示されます。

## STEP 5: AI 審査を有効にする（社内確認の後）

導入手順書の STEP 0（外部AIへの送信可否の確認）が済んだら、**Environment** 画面で `EXTERNAL_AI_SENDING_APPROVED` を `true` にして **Save and deploy** を押します。

> この値は `render.yaml` では `sync: false` にしてあり、画面で設定した値が正です。`render.yaml` を変えて Blueprint が同期されても上書きされません。
>
> `render.yaml` に `value:` で書いてある変数（`SLACK_TRIGGER_KEYWORDS`・`LP_VIEWPORT`・`LOG_LEVEL` など）は、`render.yaml` が変わって Blueprint が同期されると、画面で変えた値が `render.yaml` の値に戻ります。これらを変えるときは `render.yaml` を変えてコミットしてください。

## STEP 6: 動画のナレーションの文字起こしを有効にする（任意・社内確認の後）

動画の音声を OpenAI に送ってよいことを確認したら（導入手順書 STEP 0）、**Environment** 画面で次の2つを設定して **Save and deploy** を押します。

| 変数 | 値 |
|---|---|
| `TRANSCRIBE_PROVIDER` | `openai` |
| `OPENAI_API_KEY` | OpenAI で発行した API キー |

Logs の起動メッセージが `video: "on（音声: gpt-transcribe）"` になれば有効です。`TRANSCRIBE_PROVIDER` も `sync: false` なので、Blueprint の同期で戻ることはありません。

---

## 運用

| やりたいこと | 方法 |
|---|---|
| コードを更新する | ブランチ `claude/great-clarke-7pcwi2` に push すると自動でデプロイされる |
| クライアント設定を変える | **Environment** → **Secret Files** で編集 → **Save and deploy** |
| 環境変数を変える | **Environment** で編集 → **Save and deploy** |
| ログを見る | **Logs** 画面 |
| 審査ログ・フィードバックを見る | **Shell** 画面で `cat /var/data/feedback.jsonl` や `tail -n 20 /var/data/reviews.jsonl` |
| 法令資料を追加する | `knowledge/` に資料と `documents.json` を追加してコミット・push（起動時に自動でアップロードされる） |
| アップデート情報を流す | `release-notes/` にお知らせを追加してコミット・push。デプロイ後の起動時に、Bot が参加しているチャンネルへ1回ずつ投稿される（Logs に `announcements`） |

### デプロイ中の動作

- ディスク付きのサービスは、古い Bot を止めてから新しい Bot を起動するため、**数秒〜数十秒、Bot が反応しない時間**があります。その間の投稿には反応しないので、投稿し直してください。
- 審査の途中で再起動した場合は、最大 20 秒（`SHUTDOWN_GRACE_SECONDS`）待ってから止まります。間に合わなかった審査は、受付メッセージが「再起動で審査が中断されました」に変わります。スレッドに「再審査」と書けばやり直せます。
- 利用者が多い時間帯の push は避けてください。

## 困ったとき

| 症状 | 対処 |
|---|---|
| Logs に「App-Level Token を更新できませんでした」（`invalid_refresh_token`） | Refresh Token が使用済み（Mac と同時に動かした、STEP 1 を飛ばした等）。STEP 1 をやり直し、**Environment** で `SLACK_APP_TOKEN` と `SLACK_APP_REFRESH_TOKEN` を新しい値にして **Save and deploy** |
| 同じ投稿に2回返信が来る | Mac の Bot が動いている。Mac 側を止める |
| Logs に「…の内容に誤りがあります」 | 表示されたファイル（Secret Files）と項目を直して **Save and deploy** |
| 起動しない（ビルドで失敗） | Logs のビルドのエラーを確認する。`package.json` の `playwright` の版を変えた場合は、`Dockerfile` の `FROM mcr.microsoft.com/playwright:v<版>-noble` も同じ版にする |
| 以前の設定（Node・512MB プラン）で作ったサービスが動画・LP に対応しない | サービスの **Settings** で Runtime（Docker）とプラン（2GB）を変える。変えられない場合は、サービスを作り直す（STEP 1 から。ディスクも新しくなるため App-Level Token の作り直しが必要） |
| LP の取得中に Bot が再起動する（Logs に out of memory） | プランを 4GB（`2c-4g`）に上げるか、`REVIEW_CONCURRENCY=1` にする |
| ディスクを作り直した・消した | 保存していたトークンが失われるため、STEP 1 からやり直す |
