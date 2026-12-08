# 導入手順書（はじめて動かすところから本番運用まで）

このリポジトリには、Phase 1 の機能がすべて実装されています。ただし、**実際の Slack・Supabase・Claude にはまだ一度も接続していません**（テストは模擬環境で実行しています）。
この手順書は、ゼロから本番運用を始めるまでにやることを、順番どおりに並べたものです。

---

## 全体の流れ

| # | ステップ | 目的 | 主な担当 | 目安 |
|---|---|---|---|---|
| 0 | [社内の事前確認](#step-0-社内の事前確認) | 外部AIへの送信可否、試験範囲、責任者を決める | 責任者・法務 | 数日〜 |
| 1 | [開発環境の準備](#step-1-開発環境の準備) | 手元で動かせる状態にする | 開発者 | 30分 |
| 2 | [Supabase の準備](#step-2-supabase-の準備) | DB とファイル置き場を作る | 開発者 | 30分 |
| 3 | [Claude API の準備](#step-3-claude-api-の準備) | AI を呼べるようにする | 開発者・管理者 | 15分 |
| 4 | [Slack アプリの準備](#step-4-slack-アプリの準備) | Bot をワークスペースに入れる | 開発者・Slack 管理者 | 30分 |
| 5 | [.env の設定](#step-5-env-の設定) | 1〜4 で得たキーを設定する | 開発者 | 10分 |
| 6 | [受付だけ動かす（AI なし）](#step-6-受付だけ動かすai-なし) | Slack と DB がつながったことを確認する | 開発者 | 30分 |
| 7 | [初期データの登録](#step-7-初期データの登録) | クライアント・商品・ルール・責任者を入れる | 開発者＋薬事担当 | 半日〜 |
| 8 | [法令・ガイドラインの登録](#step-8-法令ガイドラインの登録) | AI に参照させる公式資料を入れる | 薬事担当＋開発者 | 1〜2日 |
| 9 | [AI 審査の試運転](#step-9-ai-審査の試運転) | テスト素材で審査結果を確認する | 開発者＋薬事担当 | 1日 |
| 10 | [精度評価](#step-10-精度評価) | 過去事例 100〜200 件で、人の判断と比べる | 薬事担当＋開発者 | 1〜2週間 |
| 11 | [本番環境へのデプロイ](#step-11-本番環境へのデプロイ) | 常時稼働させる | 開発者 | 半日〜1日 |
| 12 | [運用開始](#step-12-運用開始) | 利用者への周知と、運用ルールの開始 | 責任者 | — |

0 は他のステップと並行して進められます。ただし、**9 の前に必ず 0 を終えてください**。

---

## STEP 0: 社内の事前確認

コードの作業ではありませんが、ここが決まらないと AI 審査を始められません。

- [ ] **外部AIへの送信可否**: 未公開クリエイティブやクライアント情報を Anthropic（Claude API）に送ってよいかを、クライアント契約と社内規程に照らして確認する
  - 確認する項目: Anthropic の商用利用規約、データの保持期間、学習への利用有無、処理地域
  - 確認できるまで `EXTERNAL_AI_SENDING_APPROVED=false` のままにする。この間、Bot は依頼を受け付けても AI 審査は実行しない
- [ ] **試験運用の範囲**: 最初に使うクライアント1社、商品、Slack チャンネル1つを決める
- [ ] **責任者（approver）**: フィードバックを承認して事例ナレッジに反映する人を決める
- [ ] **素材の保存期間**: 既定は 180 日（`ASSET_RETENTION_DAYS`）。期間が過ぎた画像は自動で削除され、審査結果のテキストは残る
- [ ] **費用の上限**: 1依頼あたり AI を 7 回呼ぶ。STEP 9 で実際の単価を測るまでは、Claude Console で月の利用上限を設定しておく

---

## STEP 1: 開発環境の準備

必要なもの: Node.js 22 以上、Git。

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

```bash
npm run typecheck
```

✅ 完了の目安: テストがすべて passed になる。

---

## STEP 2: Supabase の準備

### 2-1. プロジェクトを作る

1. https://supabase.com でアカウントを作成し、**New project** を押す
2. Region は **Northeast Asia (Tokyo)** を推奨
3. データベースのパスワードは控えておく（`supabase db push` を使う場合に必要）

### 2-2. テーブルを作る

`supabase/migrations/` の SQL を、**ファイル名の順に**実行します。

| 順番 | ファイル | 内容 |
|---|---|---|
| 1 | `20261208000000_init.sql` | 全テーブル・商材区分 11 種・Storage バケットの作成 |
| 2 | `20261208010000_claude_files.sql` | Claude Files API 用の列への変更 |

方法は2通りあります。

- **画面から**: Supabase の **SQL Editor** に、各ファイルの中身を貼り付けて **Run**
- **CLI から**（Supabase CLI を入れている場合）:

```bash
supabase link --project-ref <プロジェクトID>
```

```bash
supabase db push
```

### 2-3. 確認する

- [ ] **Table Editor** にテーブルが 16 個ある（`review_requests`、`knowledge_documents` など）
- [ ] `product_categories` に 11 行ある
- [ ] **Storage** に `review-assets` バケットがあり、**Public ではない**

### 2-4. キーを控える

**Project Settings → API** から、次の2つを控えます。

| 画面の表示 | `.env` の変数 |
|---|---|
| Project URL | `SUPABASE_URL` |
| `service_role` key（secret） | `SUPABASE_SERVICE_ROLE_KEY` |

> ⚠️ `service_role` キーは全データを読み書きできます。サーバーの `.env` だけに置き、Slack・チャット・リポジトリには貼らないでください。

---

## STEP 3: Claude API の準備

1. https://platform.claude.com （Claude Console）にサインインする。claude.ai とは別のアカウントです
2. **Billing** で支払い方法を登録し、**利用上限（spend limit）** を設定する
3. **API Keys** でキーを発行し、`ANTHROPIC_API_KEY` に設定する
   - 用途ごとにキーを分けると、あとで利用量を追いやすくなります（例: 開発用と本番用）

ローカルで試すだけなら、API キーの代わりに次のコマンドでブラウザからサインインする方法もあります（`ANTHROPIC_API_KEY` は空のままで動きます）。

```bash
ant auth login
```

> Claude Code を使って開発している場合の注意: Claude Code が自身の `/login` の期限切れを警告したら、先に `/login` をやり直してください。やり直さないと、Claude Code が確認なしにこのサインインへ切り替わり、会話をこの Console の組織に送って課金することがあります。

モデルと思考の深さは `.env` の `CLAUDE_MODEL`（既定は Opus）と `CLAUDE_EFFORT`（既定 `high`）で変えられます。最初は既定のまま始めてください。

---

## STEP 4: Slack アプリの準備

詳細と権限の理由は [slack-app-setup.md](slack-app-setup.md) にあります。ここでは開発時に使う **Socket Mode**（公開 URL が要らない方式）の手順を書きます。

### 4-1. アプリを作る

1. https://api.slack.com/apps → **Create New App** → **From a manifest**
2. ワークスペースを選び、`slack/manifest.yml` の中身を貼り付けて作成する
3. **Install to Workspace** を押す。ワークスペースの設定によっては、Slack 管理者の承認が必要です

### 4-2. トークンを控える

| 取得場所 | `.env` の変数 |
|---|---|
| **OAuth & Permissions** → Bot User OAuth Token（`xoxb-`） | `SLACK_BOT_TOKEN` |
| **Basic Information** → Signing Secret | `SLACK_SIGNING_SECRET` |
| **Basic Information** → App-Level Tokens → **Generate**（スコープ `connections:write`、`xapp-`） | `SLACK_APP_TOKEN` |

### 4-3. 試験用チャンネルを用意する

1. 試験用チャンネルを作る（例: `#creative-check-test`）。メンバーは、素材を見てよい人だけにする
2. チャンネルで次のコマンドを実行し、Bot を招待する

```
/invite @yakuji-check
```

3. チャンネルIDを控える: チャンネル名をクリック → 一番下の「チャンネルID」（`C` で始まる）

---

## STEP 5: .env の設定

```bash
cp .env.example .env
```

`.env` を開き、STEP 2〜4 で控えた値を入れます。

| 変数 | 値 |
|---|---|
| `SLACK_BOT_TOKEN` / `SLACK_SIGNING_SECRET` / `SLACK_APP_TOKEN` | STEP 4 |
| `SLACK_SOCKET_MODE` | `true` |
| `SLACK_REVIEW_CHANNEL_IDS` | STEP 4-3 のチャンネルID（試験中は1つに限定する） |
| `ANTHROPIC_API_KEY` | STEP 3（`ant auth login` を使うなら空のまま） |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | STEP 2 |
| `EXTERNAL_AI_SENDING_APPROVED` | **`false` のまま**（STEP 9 で `true` にする） |

その他の変数は既定値のままで構いません。各項目の説明は `.env.example` のコメントにあります。

> `.env` は `.gitignore` 済みです。コミットしないでください。

---

## STEP 6: 受付だけ動かす（AI なし）

AI を呼ばない状態で、「Slack → アプリ → DB」の配線を確かめます。

```bash
npm run dev
```

ログに `creative compliance bot started` が出れば起動しています。設定に誤りがあれば、起動時に不足項目をまとめて表示して止まります。

### 試すこと

| 操作 | 期待される動き |
|---|---|
| 試験用チャンネルに画像を添付し「薬事チェックお願いします」と投稿 | スレッドに受付メッセージ → 続けて「外部AIへの送信が未確認のため実行できません」 |
| `/check-creative help` | 使い方が自分にだけ表示される |
| `/check-creative` | 依頼フォームが開く |

### DB で確認すること（Supabase の Table Editor）

- [ ] `review_requests` に1行あり、`status` が `blocked`
- [ ] `review_assets` に画像の記録があり、Storage の `review-assets` にファイルがある
- [ ] `audit_logs` に記録が増えている

✅ ここまでできれば、Slack と Supabase の接続は完了です。

---

## STEP 7: 初期データの登録

`supabase/seed.example.sql` がひな形です。**クライアントの実データはリポジトリに入れない**ため、コピーしてから編集します。

```bash
cp supabase/seed.example.sql supabase/seed.local.sql
```

`*.local.sql` は `.gitignore` 済みです。編集したら Supabase の SQL Editor で実行します（**初回の1回だけ**。2回実行すると、エビデンスとルールが重複します）。少量であれば、Table Editor から直接入力しても構いません。

### 登録するもの

| テーブル | 中身 | 誰が用意するか | 注意 |
|---|---|---|---|
| `clients` | クライアント名、`slug`（英字の識別子） | 開発者 | — |
| `products` | 商品名、商材区分、`approved_claims`（訴求してよい範囲）、`prohibited_claims` | **薬事担当** | 承認・届出の範囲や、クライアントと確認済みの内容だけを書く。推測で書かない |
| `evidence_documents` | 根拠資料の名前、`scope`（誰に・どの条件で・何を・どの数値で） | 薬事担当 | `scope` が具体的なほど、エビデンスの観点の審査精度が上がる |
| `client_rules` | クライアント独自の禁止表現・必須注釈・表記ルール | 担当営業・薬事 | `status='active'`、承認者・承認日を記入する。`keywords` は事前検出のヒント |
| `channel_bindings` | チャンネルID ↔ クライアント・商品・商材区分・媒体の既定値 | 開発者 | **これを入れないと、商材区分が不明として毎回確認を求められる** |
| `slack_user_roles` | 責任者の Slack ユーザーID と `role='approver'` | 開発者 | `client_ids` を空にすると全クライアントの承認者になる |

**商材区分コード**（`category_code` に入れる値）:

| コード | 区分 | コード | 区分 |
|---|---|---|---|
| `health_food` | 健康食品 | `quasi_drug` | 医薬部外品 |
| `fnfc` | 機能性表示食品 | `otc_drug` | 一般用医薬品 |
| `foshu` | 特定保健用食品 | `medical_device` | 医療機器 |
| `fnfc_nutrient` | 栄養機能食品 | `medical_service` | 医療機関・医療サービス |
| `cosmetics` | 化粧品 | `general` / `unknown` | その他一般 / 不明 |

正確な一覧は `product_categories` テーブルで確認してください。

**Slack ユーザーIDの調べ方**: プロフィールを開く → 「⋮」 → 「メンバーIDをコピー」（`U` で始まる）。

---

## STEP 8: 法令・ガイドラインの登録

AI が「根拠」として引用できるのは、ここで登録した資料だけです。登録しなくても審査は動きますが、法令上の指摘はすべて「一般知識に基づく（登録資料での裏付けなし）」と表示され、人の確認が必須になります。

### 8-1. 資料を集める（薬事担当）

候補の一覧は [knowledge.md](knowledge.md#81-法令ガイドライン) にあります。最初は試験対象の商材区分に関係するものから、5〜10 件程度で始めるのがおすすめです。

- **必ず発行元（厚生労働省・消費者庁など）の公式サイトから最新版を取得する**
- 形式は PDF、`.txt`、`.md` のいずれか。数百ページある資料は、関係する章ごとに分けると精度と費用の両面で有利です
- ファイルは `knowledge/files/` に置く

### 8-2. 一覧を作る

```bash
cp knowledge/documents.example.json knowledge/documents.json
```

資料ごとに、次の項目を書きます。

| 項目 | 内容 |
|---|---|
| `key` | 資料の識別子（英数字。あとから変えない） |
| `path` | `files/○○.pdf` |
| `title` / `issuer` | 資料名 / 発行元。AI が根拠として引用する名前になる |
| `published_at` / `effective_from` | 公開日 / 適用開始日 |
| `status` | 現行は `active`。改正で古くなったら `superseded` |
| `applies_to_categories` | 対象の商材区分コード。空なら全区分 |

### 8-3. 同期する

```bash
npm run knowledge:sync -- --dry-run
```

内容に問題がなければ、本番の同期を実行します。

```bash
npm run knowledge:sync
```

✅ `knowledge_documents` テーブルに行が増え、`anthropic_file_id` が入っていれば完了です。

法令が改正されたら、旧資料を `superseded` にし、新資料を `active` で追加して再度同期します。旧資料は自動で審査から外れます。

---

## STEP 9: AI 審査の試運転

**STEP 0 の確認が済んでから**行ってください。

1. `.env` の `EXTERNAL_AI_SENDING_APPROVED=true` にして、`npm run dev` を再起動する
2. **自作のテスト素材**で試す（最初はクライアントの未公開素材を使わない）。次のような、結果が予想できる素材を用意すると確認しやすくなります

| テスト素材の例 | 期待される結果 |
|---|---|
| 化粧品で「シミが消える」 | 🔴 高リスク（承認効能を超える） |
| 健康食品で「血圧が下がる」 | 🔴 高リスク（医薬品的な効能） |
| 「満足度98%」だけで注釈なし | 🟡 要確認（根拠・注釈不足） |
| 商材区分なしのチャンネルで依頼 | 区分を入力するよう求められる |
| 問題のない一般的なコピー | 🟢 低リスク |

3. 結果スレッドに修正版を投稿して、再審査が動くことを確認する
4. 指摘のフィードバックボタンを押す → 責任者が `/check-creative pending` で承認 → `creative_cases` に事例が入ることを確認する

### 見ておくこと

- [ ] 1件あたりの所要時間（目安 1〜3 分）
- [ ] **1件あたりの費用**: `review_results.token_usage`（入力・出力・キャッシュのトークン数）と、Claude Console の Usage 画面
- [ ] 指摘の根拠（📚）に、STEP 8 で登録した資料名が出ているか
- [ ] Slack の表示が崩れていないか（長い指摘、多数の指摘）

費用が想定より高い場合は、`CLAUDE_EFFORT=medium` にする、`MAX_LAW_DOCUMENTS` を減らす、資料を関係する章に絞る、といった方法で下げられます（[review-engine.md](review-engine.md)）。

---

## STEP 10: 精度評価

本格運用の前に、「人の判断と比べてどれくらい当たるか」を測ります。詳細は [roadmap.md](roadmap.md#精度評価本格運用前) にあります。

1. **事例を集める**（薬事担当）: 過去に人が審査した素材 100〜200 件。表計算ソフトで次の列を作る
   - 素材ファイル、商材区分、媒体、人の最終判断（OK / NG / 修正後OK）、NG の箇所と理由
   - NG と OK の両方を含める（OK の素材で過剰判定を測るため）
2. **Bot で審査する**: 評価用チャンネルを作り、順に投稿する。結果は DB に `prompt_version` 付きで残る
3. **集計する**: 特に重視するのは次の2つ
   - **見逃し率**: 人が NG とした箇所を、AI が指摘しなかった割合（最も重く扱う）
   - **過剰判定率**: AI の指摘のうち、人が問題なしとした割合
4. **調整する**: 見逃しの傾向に合わせて `src/review/prompts/` を直し、`PROMPT_VERSION` を上げて再評価する。前の版と数値を比べる

> 現在、評価を自動で流して集計するスクリプトはありません。件数が多い場合は、事例の一覧（CSV）を読み込んで一括審査・集計するスクリプトを追加すると効率的です。

**合格ラインは、クライアントと合意して決めてください**（例: 重大リスクの検出率 95% 以上）。

---

## STEP 11: 本番環境へのデプロイ

### 11-1. 動かす場所を決める

このアプリは**常に起動し続けるプロセス**です（審査キューをメモリで持っているため）。次の条件を満たす場所を選びます。

- 常時稼働できる（リクエストがないと止まる種類のサーバーレスは不向き）
- **起動するのは1台だけ**（2台以上にする場合は [architecture.md](architecture.md#スケールさせるとき) の対応が必要）
- 環境変数を秘密情報として設定できる

例: 社内サーバーや VM（Docker / systemd / pm2 で常駐）、Render・Railway・Fly.io などのコンテナサービス、Cloud Run（最小インスタンス数を 1 にする）。

### 11-2. 接続方式を決める

| 方式 | 向いている場合 | 必要なこと |
|---|---|---|
| Socket Mode（開発と同じ） | 社内サーバーで動かす、公開URLを持ちたくない | そのままでよい |
| HTTP | 公開URLを持てる環境 | `SLACK_SOCKET_MODE=false`。マニフェストの3か所に `https://<ホスト>/slack/events` を設定（[slack-app-setup.md](slack-app-setup.md#http-モード本番)） |

### 11-3. ビルドして起動する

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
- 本番用には Claude API キーを別に発行し、Slack アプリも本番用に分けるのが安全
- HTTP モードでは `GET /healthz` をヘルスチェックに使える

### 11-4. 本番前のチェック

[security-operations.md の運用チェックリスト](security-operations.md#運用チェックリスト導入前)をすべて満たしてください。

---

## STEP 12: 運用開始

- [ ] **利用者への周知**: 「AI の結果は一次審査であり、適法性の保証ではない」こと、依頼の仕方（投稿＋トリガー語、または `/check-creative`）、再審査の仕方（結果スレッドに修正版を投稿）
- [ ] **フィードバックの習慣化**: 担当者は指摘ごとに「妥当／過剰判定」を押す。見逃しは「見逃し報告」
- [ ] **責任者の定例作業**: 週1回など定期的に `/check-creative pending` で承認・却下する。承認したものが事例ナレッジになる
- [ ] **ナレッジの更新**: 法令改正 → STEP 8 の再同期。新クライアント → STEP 7 の登録
- [ ] **費用の確認**: 月1回、Claude Console の Usage と `review_results.token_usage` を確認する
- [ ] **定期的な再評価**: プロンプトを変えたら STEP 10 の事例で再評価する

---

## 困ったとき

| 症状 | 確認すること |
|---|---|
| 起動時に「環境変数の設定に誤りがあります」 | 表示された変数を `.env` で確認する。`MAX_FILE_SIZE_MB` は 7.5 以下、`MAX_FILES_PER_REQUEST` は 20 以下 |
| 起動時に「Slack の認証に失敗しました」 | `SLACK_BOT_TOKEN` が `xoxb-` で始まるか。アプリを再インストールした後はトークンが変わる |
| 投稿しても Bot が反応しない | Bot をチャンネルに招待したか。`SLACK_REVIEW_CHANNEL_IDS` にそのチャンネルが入っているか。トリガー語（`SLACK_TRIGGER_KEYWORDS`）を含めたか。Socket Mode なら `SLACK_APP_TOKEN` が正しいか |
| 「外部AIへの送信が未確認」と出る | `EXTERNAL_AI_SENDING_APPROVED=true` にして再起動する（STEP 0 の確認後） |
| 毎回、商材区分を聞かれる／判定保留になる | `channel_bindings` にチャンネルを登録する、またはフォームで区分を選ぶ |
| 審査が失敗し、ログに 401 / authentication | `ANTHROPIC_API_KEY` を確認する。`ant auth login` を使う場合は `ant auth status` で確認する |
| 審査が失敗し、ログに 429 / rate limit | 同時実行数 `REVIEW_CONCURRENCY` を下げる、または Console で利用枠を確認する |
| 「AIが応答を拒否しました」 | 安全判定による拒否（別モデルでの自動再実行も拒否された）。素材を変えずに再現するか確認し、続くようであれば内容を記録して相談する |
| 根拠に登録資料が出てこない | `knowledge_documents` の `status=active` と `anthropic_file_id` を確認する。`applies_to_categories` が依頼の商材区分と合っているか |
| 画像が大きすぎて受け付けられない | 1枚 7MB 以下に圧縮する（PNG なら JPEG に変換すると小さくなることが多い） |

ログは `LOG_LEVEL=debug` にすると詳しくなります。

---

## このあと開発するもの（候補）

運用を始めてから必要に応じて取り組むものです。優先順位は試験運用の結果で決めてください。

| 候補 | 理由 | 参考 |
|---|---|---|
| 精度評価の一括実行・集計スクリプト | STEP 10 を繰り返し実行しやすくする | [roadmap.md](roadmap.md) |
| ナレッジ管理画面（Slack モーダルなど） | SQL を書かずにクライアント・ルールを登録できるようにする | Phase 3 |
| 動画・LP・PDF への対応 | 素材の種類を広げる | Phase 2 |
| 複数台での稼働 | 利用量が増えたとき | [architecture.md](architecture.md#スケールさせるとき) |
