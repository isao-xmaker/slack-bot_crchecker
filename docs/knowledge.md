# ナレッジ管理（設定ファイルの書き方）

構想 §8 の4階層を、置き場所を分けて管理します。プロンプトでも `[law_guideline]` `[product_info]` `[client_rule]` `[case]` のタグで区別して渡します。

| 階層 | 置き場所 | 審査での扱い |
|---|---|---|
| 8.1 法令・行政ガイドライン | `knowledge/documents.json` ＋ `knowledge/files/`（→ Claude Files API） | 現行（`status: active`）かつ商材区分に該当する資料を文書として添付（最大 `MAX_LAW_DOCUMENTS` 件） |
| 8.2 商材・商品情報 | `config/clients/<id>.yml` の `products` | 商品が特定できたときだけ提示。訴求可能範囲が未登録なら「未確認」として扱う |
| 8.3 クライアント独自ルール | 同 `rules` | 法令と区別して提示。媒体限定のルールはその媒体のときだけ。禁止表現の `keywords` は見落とし補完に使う |
| 8.4 表現事例 | 同 `cases` | 参考情報として提示（現在も適法とは限らない） |

**他クライアントの情報は審査に入れません。** 審査に使うのは、そのチャンネル（または依頼文の商品）から決まった 1 クライアントの設定だけです。

## config/ の構成

```
config/
  channels.yml          チャンネル → クライアント・商品・商材区分・媒体の既定値
  clients/
    <id>.yml            クライアントごとの商品・ルール・事例
  client-<id>.yml       同上（フォルダを作れない置き場所用。Render の Secret Files など）
  *.example.yml         設定例（これだけがコミットされる）
```

- Render では `CONFIG_DIR=/etc/secrets` とし、Secret Files に `channels.yml` と `client-<id>.yml` を置きます（[deploy-render.md](deploy-render.md)）。
- 設定例をコピーして作ります: `cp config/channels.example.yml config/channels.yml`、`cp config/clients/sample.example.yml config/clients/<id>.yml`
- クライアント情報を含むため、`*.example.yml` 以外は `.gitignore` 済みです。サーバーへは Git 以外の方法（安全なファイル共有、シークレット管理、永続ボリューム等）で置いてください。
- **審査のたびに読み直す**ので、編集は再起動なしで反映されます。書式に誤りがあると、依頼したスレッドに誤りの場所が表示され、審査は行われません（起動時にも検証します）。
- ファイルがなくても動きます（その場合、商材区分は毎回依頼文で指定、商品情報・ルール・事例はなし）。

### channels.yml

```yaml
channels:
  C0123456789:                 # チャンネルID
    label: サンプル社 美白美容液（Meta 広告）   # メモ（Bot は使わない）
    client: sample             # clients/*.yml の id
    product: ホワイトセラム       # 商品名（省略可）
    category: 医薬部外品         # 商材区分（省略すると商品の区分を使う）
    media: Meta                # 媒体（ルールの media と一致したものだけ適用）
```

条件の優先順位は **依頼文の指定（`区分：` `商品：`） ＞ チャンネルの既定値 ＞ 商品に登録された区分** です。
チャンネルにクライアントが設定されていない場合、依頼文の `商品：` が 1 クライアントの商品にだけ一致すれば、そのクライアントとして扱います（複数に一致したら特定しません）。

### clients/<id>.yml

全項目の例と説明は `config/clients/sample.example.yml` にあります。

| 項目 | 内容 |
|---|---|
| `id` / `name` | 英数字の id と、表示名 |
| `products[].name` / `official_name` | 依頼文の `商品：` と突き合わせる名前 |
| `products[].category` | 商材区分（下表のコードまたは日本語名） |
| `products[].regulatory_info` | 承認・届出・許可などの情報（自由な key: value） |
| `products[].approved_claims` | **訴求してよい範囲**。承認・届出の範囲や、クライアントと確認済みのものだけを書く |
| `products[].prohibited_claims` | クライアントと合意した訴求不可の表現 |
| `products[].evidence[]` | エビデンス資料。`scope` に「誰に・どの条件で・何を・どの数値で」裏付けたかを具体的に書く |
| `products[].verified_by` / `verified_at` | 誰がいつ確認した情報か（古い情報を見直すため） |
| `rules[]` | `title` `body` `type` `severity`（high / caution / info）`keywords` `media` |
| `cases[]` | `outcome`（approved / rejected / revised）`before` `after` `reason` `media` `decided_at` |

`rules[].type` は `prohibited_expression`（禁止表現）／ `recommended_expression`（推奨表現）／ `required_annotation`（必須注釈）／ `notation`（表記ルール）／ `media_rule`（媒体ルール）／ `agreed_decision`（合意済みの運用判断）／ `other`。
`prohibited_expression` の `keywords` がコピーや画像内文字に含まれていて AI が指摘しなかった場合、Bot がキーワード一致の指摘を追加します（`severity` が指摘のリスクになります）。

### 商材区分

| コード | 名称 | 依頼文で使える別名 |
|---|---|---|
| `health_food` | 健康食品（いわゆる健康食品） | 健康食品、サプリ、サプリメント |
| `fnfc` | 機能性表示食品 | 機能性 |
| `foshu` | 特定保健用食品 | トクホ、特保 |
| `fnfc_nutrient` | 栄養機能食品 | |
| `cosmetics` | 化粧品 | コスメ |
| `quasi_drug` | 医薬部外品 | 部外品、薬用化粧品 |
| `otc_drug` | 一般用医薬品 | OTC、医薬品 |
| `medical_device` | 医療機器 | |
| `medical_service` | 医療機関・医療サービス | 医療機関、クリニック、美容医療 |
| `general` | その他一般商材 | その他、一般 |
| `unknown` | 不明 | わからない（判定保留つきで審査） |

## 8.1 法令・ガイドライン

手順は [knowledge/README.md](../knowledge/README.md)。

- 資料ごとに **発行元・公開日・適用開始日・状態** を `knowledge/documents.json` に記録します。
- Bot は起動時に、現行（`status: active`）の資料を Files API にアップロードします（同じ内容のものはアップロードし直しません）。
- 改正・廃止時は旧資料を `superseded` / `repealed` にして Bot を再起動 → 審査に添付されなくなります。Files API に残った旧ファイルは `npm run knowledge:sync -- --prune` で削除できます。
- 内容を差し替えると（ファイル名に内容のハッシュが入るため）新しい版としてアップロードされます。
- `effective_to`（適用終了日）を過ぎた資料も添付しません。
- `applies_to_categories` に商材区分コードを入れると、その区分の審査にだけ添付します（空なら全区分。商材区分が不明な審査には全資料を添付）。
- 形式は PDF（`.pdf`）とテキスト（`.txt` / `.md`）。資料は審査のたびにモデルへ送られる（プロンプトキャッシュで割引）ため、関係する範囲に絞って登録してください。

候補（公式サイトから最新版を取得して登録してください）:

- 医薬品医療機器等法（薬機法）と関連する施行規則
- 医薬品等適正広告基準、同解説及び留意事項
- 医薬品等の広告に関する Q&A 等の行政資料
- 化粧品の効能効果の範囲に関する通知
- いわゆる健康食品に関する通知（医薬品的な効能効果の判断基準等）
- 健康食品に関する景品表示法及び健康増進法上の留意事項
- 景品表示法、不実証広告規制に関する指針、打消し表示に関する留意点、No.1表示に関する実態調査報告書、ステルスマーケティングに関する告示・運用基準
- 機能性表示食品の届出等に関するガイドライン
- 医療広告ガイドライン、同 Q&A
- 各広告媒体の広告ポリシー（媒体ルールとして `rules` で管理してもよい）

> 法令・ガイドラインは改正されます。名称・最新版・適用日は必ず発行元のサイトで確認してから登録してください。

## フィードバックからナレッジへ

指摘の「…」メニューで記録されたフィードバックは `data/feedback.jsonl` に、指摘の本文と一緒に残ります（1行1件の JSON）。

```json
{"at":"2026-12-08T03:00:00.000Z","verdict":"over_detection","seq":2,"user":"U123","channel":"C0123456789","thread_ts":"...","finding":"🟡 #2 リスク中｜🤝 クライアント判断｜本文コピー ...","result_head":"🔴 総合：リスク高"}
```

AI の判断を自動で正解データにはしません。定期的に担当者が見直し、

- 「過剰判定」が続く表現 → クライアントと合意できれば `rules`（`agreed_decision`）や `cases`（`approved`）に追加
- 「修正案を採用」 → `cases`（`revised`、修正前→修正後）に追加
- 見逃しに気づいた表現 → `rules`（`prohibited_expression` と `keywords`）に追加

のように `config/clients/<id>.yml` に反映してください。
