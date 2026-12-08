/**
 * 法令・行政ガイドライン（ナレッジ 8.1）を OpenAI Vector Store と Supabase に同期する。
 *
 *   npm run knowledge:sync               # 差分を反映
 *   npm run knowledge:sync -- --dry-run  # 何をするかだけ表示
 *
 * 入力: knowledge/documents.json（knowledge/documents.example.json を参照）
 *  - status=active の資料だけを Vector Store に置き、属性 status=active を付ける
 *    （審査時の file_search は status=active で絞り込むため、旧版は検索に出ない）
 *  - status が superseded / repealed に変わった資料は Vector Store から外す
 *  - 内容（checksum）が変わった資料は再アップロードする
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import OpenAI, { toFile } from 'openai';
import { z } from 'zod';
import { createClient } from '@supabase/supabase-js';

const DocSchema = z.object({
  key: z.string().min(1).describe('資料を一意に識別するキー（変更しない）'),
  path: z.string().min(1),
  doc_type: z.enum(['law', 'ordinance', 'notice', 'guideline', 'qa', 'public_material', 'other']),
  title: z.string().min(1),
  issuer: z.string().min(1),
  source_url: z.string().nullable().optional(),
  published_at: z.string().nullable().optional(),
  effective_from: z.string().nullable().optional(),
  effective_to: z.string().nullable().optional(),
  source_updated_at: z.string().nullable().optional(),
  status: z.enum(['draft', 'active', 'superseded', 'repealed']),
  applies_to_categories: z.array(z.string()).default([]),
  notes: z.string().nullable().optional(),
});

const dryRun = process.argv.includes('--dry-run');
const root = resolve(process.cwd(), 'knowledge');

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} が未設定です`);
  return v;
}

async function main() {
  const docs = z.array(DocSchema).parse(JSON.parse(readFileSync(resolve(root, 'documents.json'), 'utf8')));
  const vectorStoreId = need('OPENAI_VECTOR_STORE_IDS').split(',')[0]!.trim();
  const openai = new OpenAI({ apiKey: need('OPENAI_API_KEY') });
  const db = createClient(need('SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

  for (const doc of docs) {
    const filePath = resolve(root, doc.path);
    const bytes = readFileSync(filePath);
    const checksum = createHash('sha256').update(bytes).digest('hex');

    const { data: existing, error } = await db
      .from('knowledge_documents')
      .select('id, status, checksum, openai_file_id, vector_store_id')
      .eq('doc_key', doc.key)
      .maybeSingle();
    if (error) throw error;

    const shouldBeIndexed = doc.status === 'active';
    const isIndexed = !!existing?.openai_file_id && existing.vector_store_id === vectorStoreId;
    const contentChanged = existing?.checksum !== checksum;

    let openaiFileId: string | null = existing?.openai_file_id ?? null;
    const actions: string[] = [];

    // 外す：非現行になった or 内容が変わった
    if (isIndexed && (!shouldBeIndexed || contentChanged)) {
      actions.push('remove-from-vector-store');
      if (!dryRun) {
        await openai.vectorStores.files.delete(existing!.openai_file_id!, { vector_store_id: vectorStoreId }).catch(() => undefined);
      }
      openaiFileId = null;
    }

    // 載せる：現行 かつ（未登録 or 内容変更）
    if (shouldBeIndexed && (!isIndexed || contentChanged)) {
      actions.push('upload');
      if (!dryRun) {
        const file = await openai.files.create({ file: await toFile(bytes, basename(filePath)), purpose: 'assistants' });
        await openai.vectorStores.files.createAndPoll(vectorStoreId, {
          file_id: file.id,
          attributes: {
            status: 'active',
            doc_type: doc.doc_type,
            issuer: doc.issuer.slice(0, 512),
            title: doc.title.slice(0, 512),
            categories: doc.applies_to_categories.join(',').slice(0, 512),
            effective_from: doc.effective_from ?? '',
          },
        });
        openaiFileId = file.id;
      }
    }

    const row = {
      doc_type: doc.doc_type,
      title: doc.title,
      issuer: doc.issuer,
      source_url: doc.source_url ?? null,
      published_at: doc.published_at ?? null,
      effective_from: doc.effective_from ?? null,
      effective_to: doc.effective_to ?? null,
      source_updated_at: doc.source_updated_at ?? null,
      status: doc.status,
      applies_to_categories: doc.applies_to_categories,
      checksum,
      openai_file_id: openaiFileId,
      vector_store_id: openaiFileId ? vectorStoreId : null,
      doc_key: doc.key,
      notes: doc.notes ?? null,
    };
    if (!dryRun) {
      const res = existing
        ? await db.from('knowledge_documents').update(row).eq('id', existing.id)
        : await db.from('knowledge_documents').insert(row);
      if (res.error) throw res.error;
      await db.from('audit_logs').insert({
        actor: 'script:sync-knowledge',
        action: 'knowledge.synced',
        target_type: 'knowledge_documents',
        target_id: doc.key,
        details: { actions, status: doc.status },
      });
    }
    console.log(`${dryRun ? '[dry-run] ' : ''}${doc.key}: ${doc.status} ${actions.length > 0 ? actions.join(', ') : 'no change'}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
