-- 審査エンジンを Claude API に移行したことに伴う変更。
-- 法令・ガイドラインは Vector Store の検索ではなく、Claude の Files API に登録した資料を
-- 審査時に文書として添付する方式に変わった。

alter table knowledge_documents rename column openai_file_id to anthropic_file_id;
alter table knowledge_documents drop column vector_store_id;
comment on column knowledge_documents.anthropic_file_id is
  'Claude Files API の file_id。status=active の資料だけが持つ（scripts/sync-knowledge.ts が管理）';

-- 審査時の取得（現行かつ登録済み）を速くする
create index knowledge_active_file_idx on knowledge_documents(status) where anthropic_file_id is not null;

alter table evidence_documents rename column openai_file_id to anthropic_file_id;
