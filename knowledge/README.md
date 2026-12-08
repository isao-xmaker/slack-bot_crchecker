# ナレッジ（法令・行政ガイドライン）の置き場

1. 公式サイトから資料（PDF / テキスト / Markdown）を取得し、`knowledge/files/` に置く
2. `documents.example.json` をコピーして `documents.json` を作り、資料ごとに発行元・公開日・適用開始日・状態を記入する
3. `npm run knowledge:sync -- --dry-run` で、何がアップロードされるかを確認する（任意）
4. Bot を起動（再起動）する。起動時に現行（`status: active`）の資料が Claude の Files API に自動でアップロードされる
   （同じ内容の資料はアップロードし直さない。`npm run knowledge:sync` で先にアップロードしておいてもよい）

- 改正・廃止されたら、旧資料の `status` を `superseded` / `repealed` に変え、新資料を `active` で追加して Bot を再起動する。
  審査時は `status: active` の資料だけを添付するため、旧版を現行ルールとして参照しない。
- Files API に残った旧ファイルは `npm run knowledge:sync -- --prune` で削除する
  （開発用と本番用で同じ Anthropic の組織を使っている場合、相手側が使っているファイルも消えるので注意）。
- ここに置くのはクライアント情報を含まない公開資料のみ。クライアント独自ルール・商品情報・事例は `config/clients/` で管理する（`docs/knowledge.md`）。
- 公開資料なのでコミットしてよい（デプロイ先に資料を届けるため）。容量が大きい場合は別の方法で配置してもよい。
