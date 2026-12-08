-- =====================================================================
-- 薬機法・景表法クリエイティブ審査 Bot  初期スキーマ
--
-- 方針
--  * サーバー（service_role）からのみアクセスする。全テーブルで RLS を有効化し、
--    ポリシーを作らないことで anon / authenticated キーからの読み書きを遮断する。
--  * ナレッジは 4 階層（法令・ガイドライン / 商材・商品 / クライアント独自ルール / 表現事例）
--    を別テーブルで管理し、AI に渡すときも区別して提示する。
--  * 人のフィードバックは approval_status = 'approved' になるまでナレッジへ反映しない。
-- =====================================================================

-- gen_random_uuid() は PostgreSQL 13+ の標準関数（Supabase は PG15+）

-- ---------------------------------------------------------------------
-- 共通: updated_at 自動更新
-- ---------------------------------------------------------------------
create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- =====================================================================
-- 1. マスタ
-- =====================================================================

-- 商材区分。今後の追加に備えて enum ではなくテーブルにする
create table product_categories (
  code              text primary key,
  name              text not null,
  description       text,
  -- 適用を検討する主な法令・制度（AIへのヒント。断定材料ではない）
  applicable_rules  text[] not null default '{}',
  sort_order        int not null default 100,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table clients (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  slug        text not null unique,
  notes       text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table products (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null references clients(id) on delete cascade,
  name                  text not null,
  official_name         text,
  category_code         text references product_categories(code),
  -- 承認番号・届出番号・届出表示・承認効能など、制度上の確認済み情報
  regulatory_info       jsonb not null default '{}'::jsonb,
  -- 訴求可能範囲（確認済みの効能効果・機能性の範囲）。空なら「未確認」として扱う
  approved_claims       text[] not null default '{}',
  -- 訴求してはならない範囲（クライアント合意済み等）
  prohibited_claims     text[] not null default '{}',
  notes                 text,
  verified_by           text,
  verified_at           timestamptz,
  is_active             boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (client_id, name)
);
create index products_client_idx on products(client_id);

-- 主張を裏付けるエビデンス資料
create table evidence_documents (
  id              uuid primary key default gen_random_uuid(),
  product_id      uuid not null references products(id) on delete cascade,
  title           text not null,
  -- 何を裏付ける資料か（対象成分・対象者・条件・数値など、適用範囲を具体的に）
  scope           text not null,
  summary         text,
  storage_path    text,
  openai_file_id  text,
  valid_from      date,
  valid_to        date,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index evidence_product_idx on evidence_documents(product_id);

-- チャンネルごとの既定値（クライアント・商品・商材・媒体）
create table channel_bindings (
  slack_channel_id    text primary key,
  slack_team_id       text,
  label               text,
  client_id           uuid references clients(id) on delete set null,
  product_id          uuid references products(id) on delete set null,
  category_code       text references product_categories(code),
  default_media       text,
  -- false にすると自動審査（キーワード起動）を止め、コマンド起動のみにする
  auto_review_enabled boolean not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- Slack ユーザーの権限。approver = 責任者（フィードバックのナレッジ反映を承認できる）
create table slack_user_roles (
  slack_user_id   text primary key,
  display_name    text,
  role            text not null default 'member' check (role in ('member', 'approver', 'admin')),
  -- 空配列 = 全クライアント
  client_ids      uuid[] not null default '{}',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- =====================================================================
-- 2. ナレッジ
-- =====================================================================

-- 2.1 法令・行政ガイドライン（本文は OpenAI Vector Store、ここではメタデータと改廃状態を管理）
create table knowledge_documents (
  id                    uuid primary key default gen_random_uuid(),
  -- knowledge/documents.json の key（同期スクリプトの突き合わせに使う）
  doc_key               text unique,
  doc_type              text not null check (doc_type in ('law', 'ordinance', 'notice', 'guideline', 'qa', 'public_material', 'other')),
  title                 text not null,
  issuer                text not null,
  source_url            text,
  published_at          date,
  effective_from        date,
  effective_to          date,
  source_updated_at     date,
  -- 改廃状態。active 以外は審査に使わない（Vector Store からも外す）
  status                text not null default 'active' check (status in ('draft', 'active', 'superseded', 'repealed')),
  superseded_by         uuid references knowledge_documents(id),
  applies_to_categories text[] not null default '{}',
  openai_file_id        text,
  vector_store_id       text,
  checksum              text,
  notes                 text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index knowledge_status_idx on knowledge_documents(status);

-- 2.3 クライアント独自ルール（法令上の基準と区別して提示する）
create table client_rules (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references clients(id) on delete cascade,
  product_id    uuid references products(id) on delete cascade,
  media         text,
  rule_type     text not null check (rule_type in (
                  'prohibited_expression', 'recommended_expression', 'required_annotation',
                  'notation', 'media_rule', 'agreed_decision', 'other')),
  title         text not null,
  body          text not null,
  -- 文字列一致での事前検出用（任意）。AIの判断を置き換えるものではない
  keywords      text[] not null default '{}',
  severity      text not null default 'caution' check (severity in ('high', 'caution', 'info')),
  status        text not null default 'active' check (status in ('draft', 'active', 'inactive')),
  approved_by   text,
  approved_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index client_rules_client_idx on client_rules(client_id, status);

-- 2.4 クリエイティブ表現事例（参考情報。法令判断の代替にしない）
create table creative_cases (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid references clients(id) on delete set null,
  product_id        uuid references products(id) on delete set null,
  category_code     text references product_categories(code),
  media             text,
  outcome           text not null check (outcome in ('approved', 'rejected', 'revised')),
  expression_before text,
  expression_after  text,
  reason            text,
  decided_by        text,
  decided_at        date,
  approval_status   text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  source_request_id uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index creative_cases_lookup_idx on creative_cases(category_code, approval_status);

-- =====================================================================
-- 3. 審査
-- =====================================================================

create table review_requests (
  id                  uuid primary key default gen_random_uuid(),
  slack_team_id       text,
  slack_channel_id    text not null,
  -- 審査スレッドの親 ts（結果はこのスレッドに返す）
  slack_thread_ts     text not null,
  -- 依頼メッセージ自体の ts
  slack_message_ts    text,
  requested_by        text not null,
  trigger             text not null check (trigger in ('keyword', 'mention', 'command', 'rereview')),
  client_id           uuid references clients(id),
  product_id          uuid references products(id),
  category_code       text references product_categories(code),
  media               text,
  targets             text[] not null default '{}',
  copy_text           text,
  extra_context       text,
  -- 再審査の場合、前回の依頼
  parent_request_id   uuid references review_requests(id),
  revision_no         int not null default 1,
  status              text not null default 'received' check (status in (
                        'received', 'needs_info', 'queued', 'processing', 'completed', 'failed', 'blocked')),
  overall_risk        text check (overall_risk in ('high', 'caution', 'low', 'pending')),
  error_message       text,
  -- 受付メッセージ（進捗表示に使う）と結果メッセージの ts
  ack_message_ts      text,
  result_message_ts   text,
  queued_at           timestamptz,
  started_at          timestamptz,
  completed_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index review_requests_thread_idx on review_requests(slack_channel_id, slack_thread_ts, created_at desc);
create index review_requests_status_idx on review_requests(status);
create unique index review_requests_message_uniq on review_requests(slack_channel_id, slack_message_ts)
  where slack_message_ts is not null;

create table review_assets (
  id              uuid primary key default gen_random_uuid(),
  request_id      uuid not null references review_requests(id) on delete cascade,
  kind            text not null check (kind in ('image', 'copy', 'video', 'lp', 'pdf', 'other')),
  slack_file_id   text,
  file_name       text,
  mime_type       text,
  size_bytes      bigint,
  sha256          text,
  storage_path    text,
  width           int,
  height          int,
  expires_at      timestamptz,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now()
);
create index review_assets_request_idx on review_assets(request_id);
create index review_assets_expiry_idx on review_assets(expires_at) where deleted_at is null;

create table review_results (
  id                  uuid primary key default gen_random_uuid(),
  request_id          uuid not null references review_requests(id) on delete cascade,
  overall_risk        text not null check (overall_risk in ('high', 'caution', 'low', 'pending')),
  summary             text not null,
  overall_impression  text,
  missing_info        text[] not null default '{}',
  requires_human_review boolean not null default true,
  -- 再審査時：前回指摘の解消状況サマリ
  revision_summary    text,
  model               text not null,
  prompt_version      text not null,
  knowledge_refs      jsonb not null default '[]'::jsonb,
  checker_outputs     jsonb not null default '{}'::jsonb,
  token_usage         jsonb not null default '{}'::jsonb,
  duration_ms         int,
  created_at          timestamptz not null default now()
);
create index review_results_request_idx on review_results(request_id);

create table review_findings (
  id                    uuid primary key default gen_random_uuid(),
  result_id             uuid not null references review_results(id) on delete cascade,
  request_id            uuid not null references review_requests(id) on delete cascade,
  seq                   int not null,
  risk                  text not null check (risk in ('high', 'caution', 'low', 'pending')),
  -- expression = 個別表現の問題 / overall = 広告全体としての印象
  scope                 text not null check (scope in ('expression', 'overall')),
  issue_type            text not null check (issue_type in (
                          'legal', 'misleading', 'insufficient_evidence', 'client_rule',
                          'expression', 'operational', 'missing_info')),
  -- 法的な問題か、表現上・運用上の懸念か
  legal_or_operational  text not null check (legal_or_operational in ('legal', 'operational')),
  checkers              text[] not null default '{}',
  location              text not null,
  quoted_text           text,
  reason                text not null,
  consumer_impression   text,
  basis                 jsonb not null default '[]'::jsonb,
  missing_info          text[] not null default '{}',
  suggestions           text[] not null default '{}',
  requires_human_review boolean not null default false,
  human_reviewer_roles  text[] not null default '{}',
  -- 再審査時：前回のどの指摘に対応するか / 解消状況
  previous_finding_id   uuid references review_findings(id),
  resolution_status     text not null default 'new' check (resolution_status in (
                          'new', 'unresolved', 'partially_resolved', 'resolved')),
  created_at            timestamptz not null default now()
);
create index review_findings_request_idx on review_findings(request_id);

-- 担当者フィードバック（責任者承認後にのみナレッジ反映）
create table review_feedback (
  id                    uuid primary key default gen_random_uuid(),
  request_id            uuid not null references review_requests(id) on delete cascade,
  finding_id            uuid references review_findings(id) on delete cascade,
  slack_user_id         text not null,
  verdict               text not null check (verdict in (
                          'valid', 'over_detection', 'missed', 'suggestion_adopted', 'other')),
  comment               text,
  approval_status       text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  approved_by           text,
  approved_at           timestamptz,
  applied_to_knowledge_at timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index review_feedback_request_idx on review_feedback(request_id);
create index review_feedback_pending_idx on review_feedback(approval_status) where approval_status = 'pending';

-- =====================================================================
-- 4. 運用
-- =====================================================================

-- 操作・監査ログ（追記のみ）
create table audit_logs (
  id            bigint generated always as identity primary key,
  actor         text not null,
  action        text not null,
  target_type   text,
  target_id     text,
  details       jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);
create index audit_logs_target_idx on audit_logs(target_type, target_id);
create index audit_logs_created_idx on audit_logs(created_at desc);

-- 監査ログは更新・削除させない
create or replace function forbid_audit_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_logs is append-only';
end;
$$;
create trigger audit_logs_no_update before update or delete on audit_logs
  for each row execute function forbid_audit_mutation();

-- Slack イベント重複排除（リトライ・複数インスタンス対策）
create table slack_event_dedupe (
  dedupe_key    text primary key,
  received_at   timestamptz not null default now()
);
create index slack_event_dedupe_received_idx on slack_event_dedupe(received_at);

-- =====================================================================
-- updated_at トリガー
-- =====================================================================
do $$
declare t text;
begin
  foreach t in array array[
    'product_categories', 'clients', 'products', 'evidence_documents', 'channel_bindings',
    'slack_user_roles', 'knowledge_documents', 'client_rules', 'creative_cases',
    'review_requests', 'review_feedback'
  ] loop
    execute format('create trigger %I_updated_at before update on %I for each row execute function set_updated_at()', t, t);
  end loop;
end;
$$;

-- =====================================================================
-- RLS: service_role 以外からのアクセスを遮断
-- =====================================================================
do $$
declare t text;
begin
  foreach t in array array[
    'product_categories', 'clients', 'products', 'evidence_documents', 'channel_bindings',
    'slack_user_roles', 'knowledge_documents', 'client_rules', 'creative_cases',
    'review_requests', 'review_assets', 'review_results', 'review_findings', 'review_feedback',
    'audit_logs', 'slack_event_dedupe'
  ] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end;
$$;

-- =====================================================================
-- Storage: 非公開バケット
-- =====================================================================
insert into storage.buckets (id, name, public)
values ('review-assets', 'review-assets', false)
on conflict (id) do nothing;

-- =====================================================================
-- 初期データ: 商材区分
-- =====================================================================
insert into product_categories (code, name, description, applicable_rules, sort_order) values
  ('health_food',     '健康食品（いわゆる健康食品）', '保健機能食品に該当しない一般の健康食品',
     array['医薬品医療機器等法（医薬品的な効能効果の標ぼう）', '景品表示法', '健康増進法（虚偽誇大表示）', '食品表示法'], 10),
  ('fnfc',            '機能性表示食品', '届出に基づく機能性表示。届出表示の範囲内か要確認',
     array['食品表示法・食品表示基準', '景品表示法', '健康増進法', '医薬品医療機器等法'], 20),
  ('foshu',           '特定保健用食品（トクホ）', '許可表示の範囲内か要確認',
     array['健康増進法', '景品表示法', '医薬品医療機器等法'], 30),
  ('fnfc_nutrient',   '栄養機能食品', '規格基準型。定められた栄養成分機能表示の範囲内か要確認',
     array['食品表示基準', '景品表示法', '健康増進法', '医薬品医療機器等法'], 40),
  ('cosmetics',       '化粧品', '化粧品の効能効果の範囲内か要確認',
     array['医薬品医療機器等法', '医薬品等適正広告基準', '景品表示法'], 50),
  ('quasi_drug',      '医薬部外品', '承認された効能効果の範囲内か要確認',
     array['医薬品医療機器等法', '医薬品等適正広告基準', '景品表示法'], 60),
  ('otc_drug',        '一般用医薬品', '承認効能効果の範囲内か要確認',
     array['医薬品医療機器等法', '医薬品等適正広告基準', '景品表示法'], 70),
  ('medical_device',  '医療機器', '承認・認証・届出の範囲内か要確認',
     array['医薬品医療機器等法', '医薬品等適正広告基準', '景品表示法'], 80),
  ('medical_service', '医療機関・医療サービス', '医療広告規制の対象か要確認',
     array['医療法（医療広告ガイドライン）', '景品表示法'], 90),
  ('general',         'その他一般商材', '景表法を中心に確認',
     array['景品表示法'], 100),
  ('unknown',         '不明', '商材区分が未確定。推測で審査せず判定保留とする',
     array[]::text[], 999);
