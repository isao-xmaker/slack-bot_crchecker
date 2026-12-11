# 審査エンジン

実装: `src/review/`

## 流れ

Claude への問い合わせは **1回** です。1回の呼び出しの中で、次の順に考えさせます（`prompts.ts` の `REVIEW_TASK`）。

| 段階 | 内容 | 出力項目 |
|---|---|---|
| ① 書き起こし | 画像内の文字を、小さな注釈・価格・バッジも含めて位置・目立ち度合い付きで記録する。**評価はしない** | `image_texts` |
| ② 5観点の確認 | 下表の観点を一つずつ順に検討する | — |
| ③ 統合 | 同じ箇所・同じ趣旨の問題をまとめ、指摘ごとにリスク（高・中・低）と対応の分担を決め、総合判定・総評・全体印象を作る。再審査時は前回指摘の解消状況を判定 | `findings` ほか |
| ④ ガードレール | コードで機械的に補正（下記） | — |

出力スキーマ（`schema.ts` の `ReviewOutputSchema`）は `image_texts` → `overall_impression` → `findings` → `overall_risk` の順に並べ、書き起こしと印象を先に出させてから判断させています。

### ② 観点

| 観点 | 確認すること |
|---|---|
| 法令 | 商材区分に応じた法令・告示・通知・ガイドラインとの関係。添付資料があれば資料名と箇所を根拠に書く |
| 表現 | コピー・見出し・注釈・CTA・価格表記の文言、クライアントルール適合（キーワード事前検出のヒント付き） |
| ビジュアル | 構図・人物・ビフォーアフター・図表・注釈の視認性 |
| 文脈 | 組み合わせで生じる消費者印象・誤認可能性、打消し表示の機能 |
| エビデンス | 主張と登録した商品情報・エビデンスの対応、適用範囲の一致、根拠不足 |

## リスクの程度と対応の分担

代理店は出稿の可否を決める立場ではないため、白黒をつけるのではなく、**リスクの程度と対応の選択肢を示してクライアントが判断できるようにする**方針です（`prompts.ts` の「文脈で判断する」「risk と handling」）。

- 語句が含まれていることだけでは指摘しない。商材区分・注釈・前後の文・画像・媒体を合わせて、消費者がどう受け取るかで判断する
- 同じ趣旨の表現は1つにまとめる。リスク低は伝える価値のあるものだけ（目安3件まで）
- 「違反」「NG」のような断定はリスク高に限る

| risk | 表示 | 意味 | handling（既定） |
|---|---|---|---|
| `high` | 🔴 リスク高 | 文脈を踏まえても法令違反の可能性が高い | `revise`（✏️ 修正を推奨）※コードで強制 |
| `caution` | 🟡 リスク中 | 表現・注釈・根拠資料の有無で判断が分かれるグレーゾーン | 多くは `client_decision`（🤝 クライアント判断）。代理店で直すほうが明らかによい場合は `revise` |
| `low` | 🟢 リスク低 | 大きな問題になりにくいが伝えておく価値がある | `reference`（📝 参考・任意） |
| `pending` | ⚪ 判定保留 | 情報不足で判定できない | 不足情報をクライアントに確認（`client_decision`） |

`client_decision` の指摘には、`client_decision_point`（クライアントに判断・確認してほしいこと）と `if_kept`（修正せずに使う場合のリスクと条件）を付けます。結果の1通目に「🤝 クライアントにご判断いただきたい点」としてまとめて表示します。

## ④ ガードレール（`guardrails.ts`）

AI の判断だけに任せず、運用上必ず守るルールをコードで適用します。

- **総合リスク** = 指摘と AI 判定のうち最も慎重なもの（`high` > `pending` > `caution` > `low`）
- **商材区分が不明** → `high` 以外は総合を `pending`（判定保留）にし、不足情報に「商材区分」を追加
- **一般知識だけを根拠にした法的指摘** → 理由に「登録ナレッジでの裏付けなし」と明記し、人の確認を必須に
- `high` / `pending` / 法的論点 → 人の確認を必須に
- **対応の分担**: `high` は必ず `revise`（修正を推奨）。`pending` は `reference` にしない。`client_decision` で判断してほしいことが空なら、不足情報または定型文で補う
- **クライアントの禁止表現**（`type: prohibited_expression` の `keywords`）がコピーや画像内文字にあるのに AI が指摘していなければ、キーワード一致の指摘を追加（ルールの `severity` が high なら修正を推奨、それ以外はクライアント判断）
- **言い換え案・全体リライト案の禁止キーワード**: クライアントの禁止キーワードが言い換え案に含まれていれば、使う条件にその旨を足し、対応後のリスクの見込みをルールの重さまで上げる。全体リライト案に残っていれば、末尾に注意書きを足す
- 再審査で存在しない前回指摘番号（#n）を返した場合は新規扱い

## 出力（Slack に表示する項目）

構想 §10 の項目に対応しています。

| 構想の項目 | フィールド |
|---|---|
| 総合リスク | `overall_risk`（high=リスク高 / caution=リスク中 / low=リスク低 / pending=判定保留） |
| 該当箇所 | `location`, `quoted_text` |
| 問題の種類 | `issue_type`, `legal_or_operational`, `scope` |
| 判断理由 | `reason` |
| 消費者印象 | `consumer_impression`（全体は `overall_impression`） |
| 根拠 | `basis[]`（`source`, `citation`, `layer`= law_guideline / product_info / client_rule / case / general_knowledge） |
| 不足情報 | `missing_info` |
| 修正案 | `rewrites[]`（`style`= safe（守り）/ bold（攻め）、`text`、`risk_after`（差し替えた場合の見込み）、`note`（使う条件））、`suggestions`（言い換え以外の対応） |
| 全体リライト案 | `overall_rewrite`（画像内の文字・本文コピーを守り寄りに書き直した全文。動画のナレーション・LP 本文は含めない） |
| 人による確認 | `requires_human_review`, `human_reviewer_roles` |
| 対応の分担 | `handling`（revise / client_decision / reference）, `client_decision_point`, `if_kept` |

## プロンプトの原則（`prompts.ts`）

1. 推測で断定しない。情報不足は `pending` とし、何が必要かを書く
2. 商材区分で基準が変わる。区分不明なら区分で結論が変わる論点は `pending`
3. 4種のナレッジを混同しない（クライアントルールは法令ではない、事例は現在の適法性を保証しない）
4. 根拠には実際に与えられた資料だけを記載し、条文番号や通知名を作らない。一般知識は `general_knowledge` と明示
5. 法的な問題と表現・運用上の懸念、個別表現と全体印象を区別する
6. 修正案は訴求意図を保ちつつリスクを下げる具体案。文言の問題には「守り」と「攻め」の言い換えを1つずつ、差し替えた場合のリスクの見込みと使う条件を付ける。難しければそう書く

プロンプトを変えたら `PROMPT_VERSION` を更新してください。`data/reviews.jsonl` に記録され、精度評価で版ごとに比較できます。

## 審査レポート（PDF）（`src/report/`）

結果のメッセージを投稿したあと、同じ審査結果から HTML を組み立て（`html.ts`）、Chromium で A4 の PDF にして（`pdf.ts`）、結果のスレッドに添付します（`files:write`、`filesUploadV2`）。AI の呼び出しは増えません。

- HTML に入れる AI 出力・利用者の入力はすべて `escapeHtml` を通す。CSP は `default-src 'none'`
- PDF 化する Chromium は JavaScript 無効・全通信遮断。LP の取得と同じく同時に 1 件だけ（メモリ節約）
- 受付メッセージは結果を投稿した時点で「完了」にし、そのあとレポートを作る（レポートの作成中に再起動しても「中断」と表示しない）。PDF 化は全体で 60 秒まで
- 失敗しても審査は完了扱い。受付メッセージに理由を出し、`data/reviews.jsonl` の `report`（attached / off / no_permission / failed）に残す
- `REPORT_PDF=false` で止められる。Chromium を起動できない環境では自動的に無効

## Claude API の使い方（`llm.ts`）

- モデルは `CLAUDE_MODEL`（既定は Opus。値は `.env.example`）。画像の読み取りと文脈判断の精度を優先して Opus を選んでいます
- `client.beta.messages.stream()` + `finalMessage()`。思考（adaptive thinking）が常に有効で出力が長くなり得るため、ストリーミングで受けて HTTP タイムアウトを避ける（`max_tokens` 64,000）
- 構造化出力: `betaZodOutputFormat(schema)` の JSON Schema を `output_config.format` で送る。応答は `stop_reason` を確かめてから Zod で解析・検証する（SDK の自動解析は拒否・途中終了でも先に JSON 解析が走り原因が埋もれるため使わない）。スキーマに合わない応答は例外
- AI に送るスキーマ（`ReviewOutputSchema`）には nullable（anyOf）を使わない。任意の文章項目は「該当しなければ空文字」で受け取り、`fromReviewOutput` で null に変えてからガードレールに渡す。anyOf はサーバー側で組み立てる文法を急に大きくし、項目が増えると「The compiled grammar is too large」（400）で依頼自体が失敗するため（2026-12-11 に実際に発生）
- 思考の深さ: `output_config.effort` を `CLAUDE_EFFORT`（既定 `high`）で指定
- 拒否時のフォールバック: `fallbacks: 'default'`（beta `server-side-fallback-2026-07-01`）。安全分類器が誤って拒否した場合、サーバー側で推奨モデルに切り替えて同じ依頼を再実行する。実際に応答したモデルは `data/reviews.jsonl` の `model` に残る。全モデルが拒否した場合（`stop_reason: refusal`）はエラーにして Slack に失敗を通知
- `stop_reason: max_tokens`（途中で打ち切り）もエラー扱い。部分的な結果は使わない
- 画像は `image` ブロック（base64）。Claude API の上限は 1枚 base64 で 10MB のため、`MAX_FILE_SIZE_MB` は 7.5 以下、1リクエスト 20 枚以下（超えると解像度上限が厳しくなる）に制限
- 法令・ガイドラインは Files API の `file_id` を `document` ブロックで添付。`context` に発行元・種別・施行日・「現行」を入れる。添付した資料のキーは `data/reviews.jsonl` の `law_documents` に記録
- SDK の自動リトライ 3 回（429・5xx・接続エラー）

### プロンプトキャッシュ

キャッシュは「同じ並びの先頭部分」にしか効かないため、並び順を固定しています。

| 位置 | 内容 | キャッシュ |
|---|---|---|
| system | 共通指示（審査ごとに変えない） | ✅（breakpoint 1） |
| user 先頭 | 法令・ガイドライン資料（商材区分ごとに同じ並び） | ✅（最後の資料に breakpoint 2） |
| user 後半 | 画像 → 依頼ごとの情報（クライアント・商品・ルール・事例・コピー・前回結果） | — |

資料は審査をまたいで共通なので、5分以内に次の審査があれば資料部分は割引価格で読まれます。`data/reviews.jsonl` の `usage.cacheRead` / `usage.cacheWrite` で効き具合を確認できます。依頼ごとに変わる情報（依頼ID・日時など）を system や資料より前に入れないでください。キャッシュが効かなくなります。

### データの扱い

- 審査素材（画像・動画のコマ・LP のスクリーンショット・コピー・書き起こし・LP 本文）は各リクエストに直接含めて送り、Files API には保存しません
- 動画の音声は、文字起こしを有効にした場合だけ OpenAI に送ります
- Files API に置くのは公開資料（法令・ガイドライン）だけです
- 導入前に Anthropic の商用利用規約・データ保持期間を確認してください（`docs/security-operations.md`）

## 1依頼あたりのコストの目安

呼び出しは 1回。入力の大半は法令資料（PDF のページ数に比例）と画像です。動画は 1本あたり最大 24 コマ、LP は 1件あたり最大 20 枚の画面を画像として送るため、画像だけの依頼より入力が増えます（1枚あたり約 1,000〜1,600 トークン）。`VIDEO_MAX_FRAMES` と `LP_MAX_SCREENSHOTS` で調整できます。1回の依頼の画像は合計 100 枚までで、超える場合は分けて依頼するよう案内します。法令資料は `MAX_LAW_DOCUMENTS` と登録する資料の範囲（`applies_to_categories` で商材区分を指定）で抑えてください。5分以内に次の審査があれば、資料部分はキャッシュで割引されます。
`data/reviews.jsonl` の `usage` に実績が残るので、初期評価（100〜200件）で単価を把握してから運用設計してください。
