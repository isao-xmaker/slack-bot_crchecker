# ナレッジ（法令・行政ガイドライン）の置き場

1. 公式サイトから資料（PDF / テキスト / Markdown）を取得し、`knowledge/files/` に置く
2. `documents.example.json` をコピーして `documents.json` を作り、資料ごとに発行元・公開日・適用開始日・状態を記入する
3. `npm run knowledge:sync -- --dry-run` で差分を確認 → `npm run knowledge:sync` で反映（`.env` の `ANTHROPIC_API_KEY`、未設定なら `ant auth login` のサインインを使う）

- 改正・廃止されたら、旧資料の `status` を `superseded` / `repealed` に変え、新資料を `active` で追加して同期する。
  審査時は `status=active` の資料だけを添付するため、旧版を現行ルールとして参照しない。
- 資料ファイルはクライアント情報を含まない公開資料のみを置く。クライアント独自ルール・商品情報・事例は Supabase で管理する（`docs/knowledge.md`）。
- `knowledge/files/` 配下はリポジトリにコミットしない運用も可（`.gitignore` に追加）。
