import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { z } from 'zod';
import type { Logger } from '../util/logger.js';

/*
 * 法令・行政ガイドライン（公開資料）を Claude の Files API に置き、審査時に文書として添付する。
 *   knowledge/documents.json … 資料の一覧（発行元・適用日・状態）
 *   knowledge/files/         … 資料本体（PDF / .txt / .md）
 * Files API 上のファイル名に「キー＋内容のハッシュ」を入れて突き合わせるため、DB や状態ファイルは不要。
 */

export const FILE_PREFIX = 'crcheck__';

const DocSchema = z.object({
  key: z.string().regex(/^[a-z0-9_-]+$/i, 'key は英数字・ハイフン・アンダースコアのみ'),
  path: z.string().min(1),
  doc_type: z.enum(['law', 'ordinance', 'notice', 'guideline', 'qa', 'public_material', 'other']),
  title: z.string().min(1),
  issuer: z.string().min(1),
  source_url: z.string().nullish(),
  published_at: z.string().nullish(),
  effective_from: z.string().nullish(),
  effective_to: z.string().nullish(),
  source_updated_at: z.string().nullish(),
  status: z.enum(['draft', 'active', 'superseded', 'repealed']),
  /** 対象の商材区分コード。空なら全区分 */
  applies_to_categories: z.array(z.string()).default([]),
  notes: z.string().nullish(),
});
export type DocEntry = z.infer<typeof DocSchema>;

const MIME_BY_EXT: Record<string, string> = { '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/plain' };

/** 審査に添付する資料 */
export interface LawDocument {
  key: string;
  fileId: string;
  title: string;
  issuer: string;
  docType: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  categories: string[];
}

/** Files API のうち使う操作（テストでは差し替える） */
export interface FilesApi {
  list(): AsyncIterable<{ id: string; filename: string }>;
  upload(bytes: Uint8Array, filename: string, mimeType: string): Promise<{ id: string }>;
  delete(id: string): Promise<void>;
}

export interface SyncReport {
  uploaded: string[];
  unchanged: string[];
  /** 現行でなくなった・内容が変わった旧ファイル（prune 指定時のみ削除） */
  stale: string[];
  deleted: string[];
}

export function readDocuments(dir: string): DocEntry[] {
  const p = join(dir, 'documents.json');
  if (!existsSync(p)) return [];
  const parsed = z.array(DocSchema).safeParse(JSON.parse(readFileSync(p, 'utf8')));
  if (!parsed.success) {
    throw new Error(`${p} の内容に誤りがあります:\n${parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n')}`);
  }
  const keys = new Set<string>();
  for (const d of parsed.data) {
    if (keys.has(d.key)) throw new Error(`${p}: key「${d.key}」が重複しています`);
    keys.add(d.key);
  }
  return parsed.data;
}

export class LawLibrary {
  private docs: LawDocument[] = [];

  constructor(
    private readonly dir: string,
    private readonly files: FilesApi,
    private readonly logger: Logger,
  ) {}

  /**
   * documents.json の現行（active）資料を Files API に揃える。
   * - 未登録・内容が変わった資料をアップロードする
   * - prune=true のときだけ、不要になった旧ファイルを削除する
   *   （開発用と本番用で同じ Anthropic の組織を使う場合に、互いのファイルを消さないため既定は削除しない）
   */
  async sync(opts: { prune?: boolean; dryRun?: boolean } = {}): Promise<SyncReport> {
    const entries = readDocuments(this.dir);
    const remote = new Map<string, string>();
    for await (const f of this.files.list()) {
      if (f.filename.startsWith(FILE_PREFIX)) remote.set(f.filename, f.id);
    }

    const report: SyncReport = { uploaded: [], unchanged: [], stale: [], deleted: [] };
    const docs: LawDocument[] = [];
    const wanted = new Set<string>();

    for (const d of entries.filter((e) => e.status === 'active')) {
      const filePath = join(this.dir, d.path);
      const ext = extname(filePath).toLowerCase();
      const mime = MIME_BY_EXT[ext];
      if (!mime) throw new Error(`${d.key}: 未対応の形式です（${d.path}）。PDF / .txt / .md にしてください`);
      if (!existsSync(filePath)) throw new Error(`${d.key}: ファイルがありません（${filePath}）`);
      const bytes = readFileSync(filePath);
      const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
      const filename = `${FILE_PREFIX}${d.key}__${hash}${ext}`;
      wanted.add(filename);

      let fileId = remote.get(filename);
      if (fileId) {
        report.unchanged.push(d.key);
      } else {
        report.uploaded.push(d.key);
        fileId = opts.dryRun ? 'dry-run' : (await this.files.upload(bytes, filename, mime)).id;
      }
      docs.push({
        key: d.key,
        fileId,
        title: d.title,
        issuer: d.issuer,
        docType: d.doc_type,
        effectiveFrom: d.effective_from ?? null,
        effectiveTo: d.effective_to ?? null,
        categories: d.applies_to_categories,
      });
    }

    for (const [filename, id] of remote) {
      if (wanted.has(filename)) continue;
      report.stale.push(filename);
      if (opts.prune && !opts.dryRun) {
        await this.files.delete(id);
        report.deleted.push(filename);
      }
    }

    if (!opts.dryRun) this.docs = docs;
    this.logger.info(
      { uploaded: report.uploaded.length, unchanged: report.unchanged.length, stale: report.stale.length, deleted: report.deleted.length },
      'law documents synced',
    );
    return report;
  }

  /** 商材区分に適用される現行資料（区分不明なら全資料）。適用終了日を過ぎたものは除く */
  select(categoryCode: string | null, limit: number, today = new Date().toISOString().slice(0, 10)): LawDocument[] {
    return this.docs
      .filter((d) => !d.effectiveTo || d.effectiveTo >= today)
      .filter((d) => d.categories.length === 0 || !categoryCode || categoryCode === 'unknown' || d.categories.includes(categoryCode))
      .slice(0, limit);
  }

  get count(): number {
    return this.docs.length;
  }
}
