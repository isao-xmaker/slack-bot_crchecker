-- ※ 初回に1回だけ実行する想定のサンプル（evidence_documents / client_rules は再実行すると重複する）
-- 初期データの例（実際のクライアント情報に置き換えて実行する）
-- psql "$DATABASE_URL" -f supabase/seed.example.sql  または Supabase の SQL Editor で実行

-- クライアント
insert into clients (name, slug) values ('サンプル株式会社', 'sample') on conflict (slug) do nothing;

-- 商品（訴求可能範囲は、承認・届出内容やクライアント確認済みの情報だけを登録する）
insert into products (client_id, name, official_name, category_code, regulatory_info, approved_claims, prohibited_claims, verified_by, verified_at)
select id, 'サンプル美容液', 'サンプル薬用美容液 W', 'quasi_drug',
       '{"承認区分": "医薬部外品", "承認効能": ["メラニンの生成を抑え、しみ・そばかすを防ぐ"]}'::jsonb,
       array['メラニンの生成を抑え、しみ・そばかすを防ぐ'],
       array['シミが消える', 'シミが薄くなる'],
       '薬事担当', now()
from clients where slug = 'sample'
on conflict (client_id, name) do nothing;

-- エビデンス
insert into evidence_documents (product_id, title, scope, summary)
select p.id, '使用感アンケート 2026年3月', '20〜50代女性 n=120、4週間使用後の使用感（効果ではない）', '「しっとりした」と回答 87%'
from products p join clients c on c.id = p.client_id
where c.slug = 'sample' and p.name = 'サンプル美容液';

-- クライアント独自ルール
insert into client_rules (client_id, rule_type, title, body, keywords, severity, status, approved_by, approved_at)
select id, 'prohibited_expression', '「最安値」の使用禁止', '価格比較の根拠を常時維持できないため、「最安値」「業界最安」は使用しない。', array['最安値', '業界最安'], 'high', 'active', '責任者', now()
from clients where slug = 'sample';

insert into client_rules (client_id, rule_type, title, body, keywords, severity, status, approved_by, approved_at)
select id, 'required_annotation', 'アンケート結果の注釈', 'アンケート結果を表示する場合は「調査期間・対象・人数・調査主体」を同一画面内に記載する。', array['%', 'アンケート', '満足'], 'caution', 'active', '責任者', now()
from clients where slug = 'sample';

-- チャンネルの既定値（チャンネルIDは Slack のチャンネル詳細から確認）
insert into channel_bindings (slack_channel_id, label, client_id, product_id, category_code, default_media)
select 'C0123456789', '#creative-check-sample', c.id, p.id, p.category_code, 'Meta（Facebook/Instagram）'
from clients c join products p on p.client_id = c.id
where c.slug = 'sample' and p.name = 'サンプル美容液'
on conflict (slack_channel_id) do nothing;

-- 責任者（フィードバックの承認者）
insert into slack_user_roles (slack_user_id, display_name, role) values ('U0123456789', '責任者 太郎', 'approver')
on conflict (slack_user_id) do update set role = excluded.role;
