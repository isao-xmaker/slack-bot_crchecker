/**
 * 法令・行政ガイドライン（ナレッジ 8.1）を Claude の Files API と Supabase に同期する。
 *
 *   npm run knowledge:sync               # 差分を反映
 *   npm run knowledge:sync -- --dry-run  # 何をするかだけ表示
 *
 * 入力: knowledge/documents.json（knowledge/documents.example.json を参照）
 *  - status=active の資料だけを Files API に置き、file_id を knowledge_documents.anthropic_file_id に記録する
 *    （審査時は anthropic_file_id を持つ現行資料だけを文書として添付するため、旧版は審査に出ない）
 *  - status が superseded / repealed に変わった資料は、DB を更新してから Files API から削除する
 *  - 内容（checksum）が変わった資料は、新しい版を登録して DB を切り替えてから旧版を削除する
 *  - 対応形式: PDF（.pdf）、テキスト（.txt / .md）
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import Anthropic, { toFile } from '@anthropic-ai/sdk';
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

const MIME_BY_EXT: Record<string, string> = { '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/plain' };

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} が未設定です`);
  return v;
}

async function main() {
  const docs = z.array(DocSchema).parse(JSON.parse(readFileSync(resolve(root, 'documents.json'), 'utf8')));
  // ANTHROPIC_API_KEY が未設定なら `ant auth login` のプロファイルを使う
  const anthropic = new Anthropic();
  const db = createClient(need('SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

  for (const doc of docs) {
    const filePath = resolve(root, doc.path);
    const mimeType = MIME_BY_EXT[extname(filePath).toLowerCase()];
    if (!mimeType) throw new Error(`${doc.key}: 未対応の形式です（${doc.path}）。PDF / .txt / .md に変換してください`);
    const bytes = readFileSync(filePath);
    const checksum = createHash('sha256').update(bytes).digest('hex');

    const { data: existing, error } = await db
      .from('knowledge_documents')
      .select('id, status, checksum, anthropic_file_id')
      .eq('doc_key', doc.key)
      .maybeSingle();
    if (error) throw error;

    const shouldBeRegistered = doc.status === 'active';
    const oldFileId: string | null = existing?.anthropic_file_id ?? null;
    const contentChanged = existing?.checksum !== checksum;

    let fileId: string | null = oldFileId;
    const actions: string[] = [];

    // 登録する：現行 かつ（未登録 or 内容変更）
    if (shouldBeRegistered && (!oldFileId || contentChanged)) {
      actions.push('upload');
      fileId = dryRun ? 'dry-run' : (await anthropic.files.upload({ file: await toFile(bytes, basename(filePath), { type: mimeType }) })).id;
    }
    // 外す：非現行になった
    if (!shouldBeRegistered) fileId = null;
    const fileToDelete = oldFileId && oldFileId !== fileId ? oldFileId : null;
    if (fileToDelete) actions.push('delete-old-file');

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
      anthropic_file_id: fileId,
      doc_key: doc.key,
      notes: doc.notes ?? null,
    };
    if (!dryRun) {
      const res = existing
        ? await db.from('knowledge_documents').update(row).eq('id', existing.id)
        : await db.from('knowledge_documents').insert(row);
      if (res.error) throw res.error;
      // DB が新しい版（または未登録）を指してから旧ファイルを消す。審査中の参照切れを避けるため
      if (fileToDelete) {
        await anthropic.files.delete(fileToDelete).catch((e: unknown) => {
          console.warn(`${doc.key}: 旧ファイル ${fileToDelete} の削除に失敗しました（手動で削除してください）`, e);
        });
      }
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
