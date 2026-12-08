# ナレッジ管理

構想 §8 の4階層を、置き場所と更新方法を分けて管理します。

| 階層 | 置き場所 | 更新方法 | 審査での扱い |
|---|---|---|---|
| 8.1 法令・行政ガイドライン | OpenAI Vector Store（本文）＋ `knowledge_documents`（メタデータ・改廃状態） | `knowledge/documents.json` を編集 → `npm run knowledge:sync` | 法令・エビデンスチェッカーが File Search で検索。`status=active` のみ |
| 8.2 商材・商品情報 | `products`, `evidence_documents` | SQL / Supabase の Table Editor | 商品が特定されていれば全チェッカーに提示。訴求可能範囲が未登録なら「未確認」として扱う |
| 8.3 クライアント独自ルール | `client_rules` | 同上（`status=active` かつ承認者・承認日を記入） | 法令と区別して提示。`keywords` は事前検出のヒント |
| 8.4 表現事例 | `creative_cases` | フィードバック承認で自動登録、または手動 | `approval_status=approved` のみ最大10件。参考情報として提示 |

## 8.1 法令・ガイドライン

- 資料ごとに **発行元・公開日・適用開始日・更新日・状態** を `knowledge/documents.json` に記録します。
- 改正・廃止時は旧資料を `superseded` / `repealed` にして同期 → Vector Store から外れ、検索に出なくなります。
- 内容（checksum）が変わった資料は再アップロードされます。
- 同期のたびに `audit_logs` に記録されます。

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
- 各広告媒体の広告ポリシー（媒体ルールとして別管理してもよい）

> 法令・ガイドラインは改正されます。名称・最新版・適用日は必ず発行元のサイトで確認してから登録してください。

## 8.2 商品情報の登録のポイント

- `approved_claims` には、承認・届出・許可の範囲や、クライアントと確認済みの「訴求してよい範囲」だけを入れる。
- `evidence_documents.scope` には「誰に・どの条件で・何を・どの数値で」裏付けた資料かを具体的に書く。エビデンスチェッカーは主張と適用範囲の差を見ます。
- `verified_by` / `verified_at` を記録し、古くなった情報を見直せるようにする。

## フィードバックからナレッジへ

```mermaid
flowchart LR
  A[担当者のフィードバック<br/>妥当/過剰判定/修正案採用/見逃し] --> B[(review_feedback<br/>pending)]
  B --> C{責任者<br/>/check-creative pending}
  C -- 却下 --> D[rejected]
  C -- 承認 --> E[approved]
  E -->|修正案採用| F[creative_cases<br/>修正後承認: 修正前→修正後]
  E -->|妥当| G[creative_cases<br/>差し戻し: 指摘表現]
  E -->|過剰判定| H[creative_cases<br/>承認: 問題なしと判断]
  E -->|見逃し・その他| I[人が client_rules /<br/>creative_cases に登録]
```

- 承認できるのは `slack_user_roles.role` が approver / admin のユーザーのみ。自分のフィードバックは承認できません（admin を除く）。
- `client_ids` を設定した承認者は、そのクライアントの依頼だけを承認できます。
- AI の判断を自動で正解データにはしません。
