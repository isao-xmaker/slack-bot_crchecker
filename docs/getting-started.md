# 導入手順書（はじめて動かすところから本番運用まで）

このリポジトリは **Slack と Claude API で動く簡単版** です。データベースは使いません（動画のナレーションを審査する場合だけ OpenAI の文字起こし API も使います）。
ただし、**実際の Slack・Claude にはまだ一度も接続していません**（テストは模擬環境で実行しています）。
この手順書は、ゼロから本番運用を始めるまでにやることを、順番どおりに並べたものです。

---

## 全体の流れ

| # | ステップ | 目的 | 主な担当 | 目安 |
|---|---|---|---|---|
| 0 | [社内の事前確認](#step-0-社内の事前確認) | 外部AIへの送信可否、試験範囲を決める | 責任者・法務 | 数日〜 |
| 1 | [開発環境の準備](#step-1-開発環境の準備) | 手元で動かせる状態にする | 開発者 | 30分 |
| 2 | [Claude API の準備](#step-2-claude-api-の準備) | AI を呼べるようにする | 開発者・管理者 | 15分 |
| 3 | [Slack アプリの準備](#step-3-slack-アプリの準備) | Bot をワークスペースに入れる | 開発者・Slack 管理者 | 30分 |
| 4 | [.env の設定と起動確認](#step-4-env-の設定と起動確認) | Slack とつながったことを確認する | 開発者 | 20分 |
| 5 | [クライアント設定](#step-5-クライアント設定) | クライアント・商品・ルールを YAML に書く | 開発者＋薬事担当 | 半日〜 |
| 6 | [法令・ガイドラインの登録](#step-6-法令ガイドラインの登録) | AI に参照させる公式資料を入れる | 薬事担当＋開発者 | 1〜2日 |
| 7 | [AI 審査の試運転](#step-7-ai-審査の試運転) | テスト素材で審査結果を確認する | 開発者＋薬事担当 | 1日 |
| 8 | [精度評価](#step-8-精度評価) | 過去事例 100〜200 件で、人の判断と比べる | 薬事担当＋開発者 | 1〜2週間 |
| 9 | [本番環境へのデプロイ](#step-9-本番環境へのデプロイ) | 常時稼働させる | 開発者 | 半日 |
| 10 | [運用開始](#step-10-運用開始) | 利用者への周知と、運用ルールの開始 | 責任者 | — |

0 は他のステップと並行して進められます。ただし、**7 の前に必ず 0 を終えてください**。
5 と 6 は省略しても動きます（その場合、商材区分は毎回依頼文で指定し、根拠は「一般知識（裏付けなし）」として表示されます）。

---

## STEP 0: 社内の事前確認

コードの作業ではありませんが、ここが決まらないと AI 審査を始められません。

- [ ] **外部AIへの送信可否**: 未公開クリエイティブやクライアント情報を Anthropic（Claude API）に送ってよいかを、クライアント契約と社内規程に照らして確認する
  - 確認する項目: Anthropic の商用利用規約、データの保持期間、学習への利用有無、処理地域
  - 確認できるまで `EXTERNAL_AI_SENDING_APPROVED=false` のままにする。この間、Bot は依頼に「実行できません」と返す
- [ ] **動画の音声を OpenAI に送ってよいか**（動画のナレーションを審査する場合のみ）: 音声の文字起こしに OpenAI の API を使う。Claude と同じ観点（利用規約・データの保持期間・学習への利用有無）で確認する。確認できるまで `TRANSCRIBE_PROVIDER=none` のままにする（ナレーション以外の動画の審査はできる）
- [ ] **試験運用の範囲**: 最初に使うクライアント1社、商品、Slack チャンネル1つを決める
- [ ] **設定の担当者**: クライアント設定（`config/`）を編集・確認する人を決める
- [ ] **ログの保存期間**: `data/reviews.jsonl`（審査ログ）にはコピーの一部が残る。何か月残すかを決める
- [ ] **費用の上限**: STEP 7 で実際の単価を測るまでは、Claude Console で月の利用上限を設定しておく

---

## STEP 1: 開発環境の準備

必要なもの: Node.js 22 以上、Git。動画・LP も審査する場合は ffmpeg と Chromium（後の「動画・LP の審査を有効にする」で入れます）。

```bash
node -v
```

```bash
git clone <このリポジトリのURL>
```

```bash
cd slack-bot_crchecker
```

```bash
npm install
```

外部につながずに動くテストが通ることを確認します。

```bash
npm test
```

✅ 完了の目安: テストがすべて passed になる。

---

## STEP 2: Claude API の準備

1. https://platform.claude.com （Claude Console）にサインインする。claude.ai とは別のアカウントです
2. **Billing** で支払い方法を登録し、**利用上限（spend limit）** を設定する
3. **API Keys** でキーを発行し、`ANTHROPIC_API_KEY` に設定する
   - 用途ごとにキーを分けると、あとで利用量を追いやすくなります（例: 開発用と本番用）

自分の PC で試すだけなら、API キーの代わりに次のコマンドでブラウザからサインインする方法もあります（`ANTHROPIC_API_KEY` は空のままで動きます）。

```bash
ant auth login
```

> Claude Code を使って開発している場合の注意: Claude Code が自身の `/login` の期限切れを警告したら、先に `/login` をやり直してください。やり直さないと、Claude Code が確認なしにこのサインインへ切り替わり、会話をこの Console の組織に送って課金することがあります。

モデルと思考の深さは `.env` の `CLAUDE_MODEL`（既定は Opus）と `CLAUDE_EFFORT`（既定 `high`）で変えられます。最初は既定のまま始めてください。

---

## STEP 3: Slack アプリの準備

詳細と権限の理由は [slack-app-setup.md](slack-app-setup.md) にあります。ここでは **Socket Mode**（公開 URL が要らない方式）の手順を書きます。

### 3-1. アプリを作る

1. https://api.slack.com/apps → **Create New App** → **From a manifest**
2. ワークスペースを選び、`slack/manifest.yml` の中身を貼り付けて作成する
3. **Install to Workspace** を押す。ワークスペースの設定によっては、Slack 管理者の承認が必要です

### 3-2. トークンを控える

| 取得場所 | `.env` の変数 |
|---|---|
| **OAuth & Permissions** → Bot User OAuth Token（`xoxb-`） | `SLACK_BOT_TOKEN` |
| **Basic Information** → Signing Secret | `SLACK_SIGNING_SECRET` |
| **Basic Information** → App-Level Tokens → **Generate Token and Scopes**（スコープ `connections:write`） | `SLACK_APP_TOKEN` |

App-Level Token が **`xoxe.xapp-` で始まる** 場合（12時間で失効する種類）は、次の3つも控えてください。Bot が自動で更新し続けます（詳しくは [slack-app-setup.md](slack-app-setup.md#app-level-token-のローテーションxoxexapp--で始まる場合)）。

| 取得場所 | `.env` の変数 |
|---|---|
| トークン発行時に一緒に表示される Refresh Token（`xoxe-1-`。**一度しか表示されない**） | `SLACK_APP_REFRESH_TOKEN` |
| **Basic Information** → App Credentials → Client ID | `SLACK_CLIENT_ID` |
| **Basic Information** → App Credentials → Client Secret | `SLACK_CLIENT_SECRET` |

### 3-3. 試験用チャンネルを用意する

1. 試験用チャンネルを作る（例: `#creative-check-test`）。メンバーは、素材を見てよい人だけにする
2. チャンネルで次のコマンドを実行し、Bot を招待する

```
/invite @yakuji-check
```

3. チャンネルIDを控える: チャンネル名をクリック → 一番下の「チャンネルID」（`C` で始まる）

---

## STEP 4: .env の設定と起動確認

```bash
cp .env.example .env
```

`.env` を開き、STEP 2〜3 で控えた値を入れます。

> **`.env` が見つからない・開けないとき**: 名前が `.`（ドット）で始まるファイルは「隠しファイル」なので、Finder やエクスプローラーには表示されません。上のコマンドを実行したのと同じフォルダで、次のどれかを実行して開いてください。
>
> - Mac（テキストエディット）: `open -e .env`
> - Windows（メモ帳）: `notepad .env`
> - VS Code: `code .env`（または VS Code でフォルダを開くと左側の一覧に表示されます）
>
> Finder で表示したい場合は `Command + Shift + .`（ピリオド）、エクスプローラーでは「表示」→「隠しファイル」にチェックを入れます。
> `ls -a`（Windows は `dir /a`）で `.env` が一覧に出なければ、`cp` を実行したフォルダが違います。`.env.example` があるフォルダ（`slack-bot_crchecker`）に移動してからやり直してください。

| 変数 | 値 |
|---|---|
| `SLACK_BOT_TOKEN` / `SLACK_SIGNING_SECRET` / `SLACK_APP_TOKEN` | STEP 3 |
| `SLACK_APP_REFRESH_TOKEN` / `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | STEP 3（App-Level Token が `xoxe.xapp-` で始まる場合のみ） |
| `SLACK_SOCKET_MODE` | `true` |
| `SLACK_REVIEW_CHANNEL_IDS` | STEP 3-3 のチャンネルID（試験中は1つに限定する） |
| `ANTHROPIC_API_KEY` | STEP 2（`ant auth login` を使うなら空のまま） |
| `EXTERNAL_AI_SENDING_APPROVED` | **`false` のまま**（STEP 7 で `true` にする） |

その他の変数は既定値のままで構いません。各項目の説明は `.env.example` のコメントにあります。

> `.env` は `.gitignore` 済みです。コミットしないでください。

起動します。

```bash
npm run dev
```

ログに `⚡️ creative compliance bot started` が出れば Slack とつながっています。

### 試すこと

| 操作 | 期待される反応 |
|---|---|
| Bot をメンションして「使い方」 | 使い方がスレッドに返る |
| 画像を付けて「薬事チェックお願いします」 | 「外部AIサービスへの素材送信が…確認済みとして設定されていない」と返る（STEP 0 の確認前なので正しい動作） |
| トリガー語なしで普通に投稿 | 反応しない |

✅ 完了の目安: 上の3つがそのとおりに動く。

---

## STEP 5: クライアント設定

試験運用するクライアントの情報を YAML ファイルに書きます。書き方の詳細は [knowledge.md](knowledge.md) にあります。

```bash
cp config/channels.example.yml config/channels.yml
```

```bash
cp config/clients/sample.example.yml config/clients/<クライアントのid>.yml
```

1. `config/clients/<id>.yml` に、クライアント名・商品・訴求してよい範囲・エビデンス・独自ルール・過去事例を書く（薬事担当と一緒に）
2. `config/channels.yml` に、STEP 3-3 のチャンネルIDと、そのチャンネルの既定のクライアント・商品・媒体を書く
3. Bot を起動し直す（起動時に書式を検証します。以後の編集は再起動なしで反映されます）

> `config/` の実ファイルはクライアント情報なので `.gitignore` 済みです。コミットせず、社内の安全な場所で管理してください。

✅ 完了の目安: 起動ログに `config loaded` と、登録したクライアント数が出る。

---

## STEP 6: 法令・ガイドラインの登録

AI の指摘の根拠を、公式資料で裏付けるためのステップです。省略すると、法令上の根拠はすべて「一般知識（登録資料で未確認）」として表示されます。

### 6-1. 資料を集める（薬事担当）

公式サイトから最新版の PDF を取得し、`knowledge/files/` に置きます。候補の一覧は [knowledge.md](knowledge.md#81-法令ガイドライン) にあります。最初は試験運用する商材区分に関係するものだけで構いません。

### 6-2. 一覧を作る

```bash
cp knowledge/documents.example.json knowledge/documents.json
```

資料ごとに、キー・ファイルの場所・題名・発行元・公開日・適用開始日・状態（`active`）・対象の商材区分を書きます。

### 6-3. 確認して反映する

何がアップロードされるかを確認します（アップロードはしません）。

```bash
npm run knowledge:sync -- --dry-run
```

Bot を起動し直すと、現行の資料が Claude の Files API に自動でアップロードされます。

✅ 完了の目安: 起動ログの `lawDocuments` が登録した資料の数になる。

---

## STEP 7: AI 審査の試運転

**STEP 0 の確認が済んでから**行ってください。

1. `.env` の `EXTERNAL_AI_SENDING_APPROVED=true` にして、`npm run dev` を再起動する
2. **自作のテスト素材**で試す（最初はクライアントの未公開素材を使わない）。次のような、結果が予想できる素材を用意すると確認しやすくなります

| テスト素材の例 | 期待される結果 |
|---|---|
| `区分：化粧品` で「シミが消える」 | 🔴 リスク高・修正を推奨（承認効能を超える） |
| `区分：健康食品` で「血圧が下がる」 | 🔴 リスク高・修正を推奨（医薬品的な効能） |
| 「満足度98%」だけで注釈なし | 🟡 リスク中・クライアント判断（調査概要を示せるか） |
| 区分を書かず、既定値のないチャンネルで依頼 | 区分を答えるよう求められる → スレッドに `区分：化粧品` と返信すると審査される |
| 問題のない一般的なコピー | 🟢 リスク低（指摘なし、または参考のみ） |

3. 結果スレッドに修正版（画像またはコピー）を投稿して、再審査で前回指摘の解消状況が出ることを確認する
4. 指摘の「…」メニューで「過剰判定」などを選ぶ → `data/feedback.jsonl` に記録されることを確認する

### 見ておくこと

- [ ] 1件あたりの所要時間（目安 1〜3 分）
- [ ] **1件あたりの費用**: `data/reviews.jsonl` の `usage`（入力・出力・キャッシュのトークン数）と、Claude Console の Usage 画面
- [ ] 指摘の根拠（📚）に、STEP 6 で登録した資料名が出ているか
- [ ] Slack の表示が崩れていないか（長い指摘、多数の指摘）

費用が想定より高い場合は、`CLAUDE_EFFORT=medium` にする、`MAX_LAW_DOCUMENTS` を減らす、資料を関係する章に絞る、といった方法で下げられます（[review-engine.md](review-engine.md)）。

---

## 動画・LP の審査を有効にする

画像とコピーの審査が動いたら、動画と LP も審査できるようにします。Render で動かす場合は、必要なものが最初から入っているので、ここの 1〜2 は不要です（[deploy-render.md](deploy-render.md)）。

### 1. 動画用の ffmpeg を入れる（Mac）

[Homebrew](https://brew.sh/) が入っていれば、ターミナルで次を実行します。

```bash
brew install ffmpeg
```

### 2. LP と審査レポート（PDF）用の Chromium（ヘッドレスブラウザ）を入れる

リポジトリのフォルダで実行します。

```bash
npx playwright install chromium
```

### 3. 再起動して確かめる

`npm run dev` を `Ctrl + C` で止めて、もう一度起動します。起動ログに次のように出れば有効です。

```
video: "on（音声なし）"
lp: "on（mobile）"
report: "on（PDF）"
```

`off` の場合は、その直前の WARN に理由（ffmpeg が見つからない、Chromium を起動できない）が出ます。`report` が `on` でも、Slack アプリに `files:write` の権限がないとレポートは添付されません（受付メッセージに理由が出ます。権限の追加は [slack-app-setup.md](slack-app-setup.md)）。

### 4. ナレーション（音声）の文字起こしを有効にする（任意・STEP 0 の確認後）

動画の音声は Claude に直接渡せないため、OpenAI の文字起こし API で文字にしてから審査します。

1. https://platform.openai.com/ で API キーを発行する（支払い方法の登録が必要です）
2. `.env` を次のようにする

```
TRANSCRIBE_PROVIDER=openai
OPENAI_API_KEY=（発行したキー）
```

3. 再起動し、起動ログが `video: "on（音声: gpt-transcribe）"` になることを確認する

有効にしない間は、動画は映像（テロップを含む）だけを審査し、受付メッセージに「ナレーションは審査していません」と表示されます。

### 5. 試す

| 試すこと | 期待される結果 |
|---|---|
| 短い動画（MP4）を添付して「薬事チェック」 | 受付に「動画 1本」、結果の場所に「動画1 0:05」のような時刻が出る |
| 本文に公開中の LP の URL を書いて「薬事チェック」 | 受付に「LP 1件」、結果の場所に「LP1 2枚目」などが出る |
| `http://localhost/` を書いて依頼 | 「このアドレスは取得しません」と出る（安全対策） |

動画と LP は画像より時間がかかります（取り込みに数十秒〜1分、審査に1〜3分）。また、コマ画像や LP の画面が増える分、1件あたりの費用も上がります（[review-engine.md](review-engine.md#1依頼あたりのコストの目安)）。

---

## STEP 8: 精度評価

本格運用の前に、「人の判断と比べてどれくらい当たるか」を測ります。詳細は [roadmap.md](roadmap.md#精度評価本格運用前) にあります。

1. **事例を集める**（薬事担当）: 過去に人が審査した素材 100〜200 件。表計算ソフトで次の列を作る
   - 素材ファイル、商材区分、媒体、人の最終判断（OK / NG / 修正後OK）、NG の箇所と理由
   - NG と OK の両方を含める（OK の素材で過剰判定を測るため）
2. **Bot で審査する**: 評価用チャンネルを作り、順に投稿する。結果は `data/reviews.jsonl` に `prompt_version` 付きで残る
3. **集計する**: 特に重視するのは次の2つ
   - **見逃し率**: 人が NG とした箇所を、AI が指摘しなかった割合（最も重く扱う）
   - **過剰判定率**: AI の指摘のうち、人が問題なしとした割合
4. **調整する**: 見逃しの傾向に合わせて `src/review/prompts.ts` やクライアントのルールを直し、`PROMPT_VERSION` を上げて再評価する。前の版と数値を比べる

> 現在、評価を自動で流して集計するスクリプトはありません。件数が多い場合は、事例の一覧（CSV）を読み込んで一括審査・集計するスクリプトを追加すると効率的です。

**合格ラインは、クライアントと合意して決めてください**（例: 重大リスクの検出率 95% 以上）。

---

## STEP 9: 本番環境へのデプロイ

### 9-1. 動かす場所を決める

このアプリは**常に起動し続けるプロセス**です。次の条件を満たす場所を選びます。

- 常時稼働できる（リクエストがないと止まる種類のサーバーレスは不向き）
- **起動するのは1台だけ**（重複排除と審査待ちをメモリで持っているため。[architecture.md](architecture.md#制約とスケール)）
- 環境変数を秘密情報として設定できる
- `config/` と `knowledge/` を置け、`data/` を残せる（コンテナなら永続ボリューム）

例: 社内サーバーや VM（systemd / pm2 で常駐）、Render・Railway・Fly.io などのコンテナサービス（ボリューム付き）。

**Render を使う場合は [deploy-render.md](deploy-render.md) の手順に従ってください**（設定ファイル `render.yaml` を用意してあります。以下の 9-2〜9-3 は不要です）。

### 9-2. 接続方式を決める

| 方式 | 向いている場合 | 必要なこと |
|---|---|---|
| Socket Mode（開発と同じ） | 社内サーバーで動かす、公開URLを持ちたくない | そのままでよい |
| HTTP | 公開URLを持てる環境 | `SLACK_SOCKET_MODE=false`。マニフェストの2か所に `https://<ホスト>/slack/events` を設定（[slack-app-setup.md](slack-app-setup.md#http-モード本番)） |

### 9-3. ビルドして起動する

```bash
npm ci
```

```bash
npm run build
```

```bash
npm start
```

- 環境変数は `.env` ファイルではなく、ホスティング先の秘密情報の設定に入れるのが望ましい
- `config/*.yml` は Git に入っていないので、別途サーバーに置く（`CONFIG_DIR` で場所を変えられる）
- 本番用には Claude API キーを別に発行し、Slack アプリも本番用に分けるのが安全
- HTTP モードでは `GET /healthz` をヘルスチェックに使える

### 9-4. 本番前のチェック

[security-operations.md の運用チェックリスト](security-operations.md#運用チェックリスト導入前)をすべて満たしてください。

---

## STEP 10: 運用開始

- [ ] **利用者への周知**: 「AI の結果は一次審査であり、適法性の保証ではない」こと、依頼の仕方（画像＋コピーを投稿し「薬事チェックお願いします」、必要なら `区分：` `商品：`）、再審査の仕方（結果スレッドに修正版を投稿）。[使い方ガイド](usage.md) をそのまま共有できます
- [ ] **フィードバックの習慣化**: 担当者は指摘ごとに「妥当／過剰判定／修正案を採用」を選ぶ
- [ ] **設定担当の定例作業**: 週1回など定期的に `data/feedback.jsonl` を見て、合意できたものを `config/clients/<id>.yml` のルール・事例に反映する
- [ ] **ナレッジの更新**: 法令改正 → STEP 6 の一覧を更新して再起動。新クライアント → STEP 5 の設定を追加
- [ ] **費用の確認**: 月1回、Claude Console の Usage と `data/reviews.jsonl` の `usage` を確認する
- [ ] **ログの整理**: STEP 0 で決めた期間を過ぎた `data/` のログを削除・移管する
- [ ] **定期的な再評価**: プロンプトを変えたら STEP 8 の事例で再評価する

---

## 困ったとき

| 症状 | 確認すること |
|---|---|
| 起動時に「環境変数の設定に誤りがあります」 | 表示された変数を `.env` で確認する。`MAX_FILE_SIZE_MB` は 7.5 以下、`MAX_FILES_PER_REQUEST` は 20 以下 |
| 起動時・審査時に「…の内容に誤りがあります」 | 表示されたファイルと項目（例: `products.0.category`）を直す。商材区分は [knowledge.md](knowledge.md#商材区分) の名前で書く |
| 起動時に「SLACK_APP_TOKEN … が必要です」 | `SLACK_APP_TOKEN` に App-Level Token（`xapp-` または `xoxe.xapp-`）が入っているか。Bot トークン（`xoxb-`）と取り違えていないか |
| 起動時に「App-Level Token を更新できませんでした」（`invalid_refresh_token`） | Refresh Token が使用済み・誤り。App-Level Token を作り直し、`SLACK_APP_TOKEN` と `SLACK_APP_REFRESH_TOKEN` を新しい値にする。`SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` も確認する |
| 起動時に「Slack の認証に失敗しました」 | `SLACK_BOT_TOKEN` が `xoxb-` で始まるか。アプリを再インストールした後はトークンが変わる |
| 投稿しても Bot が反応しない | Bot をチャンネルに招待したか。`SLACK_REVIEW_CHANNEL_IDS` にそのチャンネルが入っているか。トリガー語（`SLACK_TRIGGER_KEYWORDS`）を含めたか。Socket Mode なら `SLACK_APP_TOKEN` が正しいか |
| 「外部AIサービスへの素材送信が…」と出る | `EXTERNAL_AI_SENDING_APPROVED=true` にして再起動する（STEP 0 の確認後） |
| 毎回、商材区分を聞かれる | `config/channels.yml` にチャンネルの `category` か `product` を設定する。または依頼文に `区分：○○` を書く |
| 「商品「○○」は設定に登録されていない」 | `config/clients/<id>.yml` の `products[].name` と依頼文の `商品：` が一致しているか |
| 審査が失敗し、ログに 401 / authentication | `ANTHROPIC_API_KEY` を確認する。`ant auth login` を使う場合は `ant auth status` で確認する |
| 審査が失敗し、ログに 429 / rate limit | 同時実行数 `REVIEW_CONCURRENCY` を下げる、または Console で利用枠を確認する |
| Slack に「AIが応答を拒否しました」 | 安全判定による拒否（別モデルでの自動再実行も拒否された）。素材を変えずに再現するか確認し、続くようであれば内容を記録して相談する |
| 根拠に登録資料が出てこない | 起動ログの `lawDocuments` の数、`法令資料の同期に失敗しました` のエラー、`documents.json` の `status: active` と `applies_to_categories` が依頼の商材区分と合っているか |
| 画像が大きすぎて受け付けられない | 1枚 7MB 以下に圧縮する（PNG なら JPEG に変換すると小さくなることが多い） |
| 起動ログが `video: "off"` | ffmpeg が入っていない。`brew install ffmpeg`、または `FFMPEG_PATH` に ffmpeg の場所を書く |
| 起動ログが `lp: "off"` | Chromium が入っていない。`npx playwright install chromium` を実行する |
| 起動ログが `report: "off"` | Chromium が入っていない（上と同じ）か、`.env` が `REPORT_PDF=false` になっている |
| 受付メッセージに「レポートを添付できませんでした」 | Slack アプリに `files:write` を追加して再インストールする（[slack-app-setup.md](slack-app-setup.md)） |
| 「ナレーションは審査していません」 | `TRANSCRIBE_PROVIDER=openai` と `OPENAI_API_KEY` を設定したか。設定済みで「文字起こしに失敗」と出る場合は、ログの `transcription failed` の内容（キーの誤り・残高不足など）を確認する |
| LP が「開けませんでした」になる | ブラウザのシークレットウィンドウで開けるか。パスワード保護・社内限定のページは開けない |
| 再起動したら審査が返ってこない | 再起動で実行中の審査は失われる。スレッドに「再審査」と書けばやり直せる |

ログは `LOG_LEVEL=debug` にすると詳しくなります。

---

## このあと開発するもの（候補）

運用を始めてから必要に応じて取り組むものです。優先順位は試験運用の結果で決めてください。省いた機能の一覧は [roadmap.md](roadmap.md#簡単版で省いたもの必要になったら追加) にあります。

| 候補 | 理由 |
|---|---|
| 精度評価の一括実行・集計スクリプト | STEP 8 を繰り返し実行しやすくする |
| 審査ログの集計（月次レポート） | `data/reviews.jsonl` から、リスク別件数・費用・よく出る指摘をまとめる |
| PDF への対応 | 素材の種類を広げる（Phase 2。動画・LP は対応済み） |
| データベースの追加 | 審査結果の検索、複数台での稼働、承認ワークフローが必要になったとき |
