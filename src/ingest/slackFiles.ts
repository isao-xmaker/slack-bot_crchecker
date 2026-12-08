import { createHash } from 'node:crypto';
import type { Store } from '../db/repository.js';
import type { ReviewAssetRow } from '../db/types.js';
import { UserFacingError } from '../util/errors.js';
import { extensionFor, isSlackFileUrl, sniffImageType, type SlackFileMeta } from './fileValidation.js';
import type { AssetStorage } from './storage.js';

export interface IngestDeps {
  store: Store;
  storage: AssetStorage;
  botToken: string;
  maxBytes: number;
  retentionDays: number;
  fetchFn?: typeof fetch;
}

/**
 * Slack のファイルを取得 → 実バイトで形式検証 → Storage に保存 → review_assets に記録。
 * 取得に失敗したファイルは理由付きで返し、依頼全体は止めない。
 */
export async function ingestSlackFiles(
  deps: IngestDeps,
  requestId: string,
  files: SlackFileMeta[],
): Promise<{ assets: ReviewAssetRow[]; failures: string[] }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const assets: ReviewAssetRow[] = [];
  const failures: string[] = [];
  const expiresAt = new Date(Date.now() + deps.retentionDays * 86400_000).toISOString();

  for (const f of files) {
    const name = f.name ?? f.id;
    try {
      const url = f.url_private_download ?? f.url_private;
      if (!url || !isSlackFileUrl(url)) throw new UserFacingError(`${name}: Slack のファイルURLではないため取得しません。`);

      const res = await fetchFn(url, {
        headers: { Authorization: `Bearer ${deps.botToken}` },
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new UserFacingError(`${name}: ファイルを取得できませんでした（HTTP ${res.status}）。Bot に files:read 権限があるか確認してください。`);
      if (res.url && !isSlackFileUrl(res.url)) throw new UserFacingError(`${name}: 想定外の転送先のため取得を中止しました。`);

      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > deps.maxBytes) throw new UserFacingError(`${name}: ファイルサイズが上限を超えています。`);
      const bytes = await readLimited(res, deps.maxBytes);

      const type = sniffImageType(bytes);
      if (!type) {
        // ログイン画面の HTML が返る（権限不足）ケースもここで弾かれる
        throw new UserFacingError(`${name}: 画像ファイルとして認識できませんでした（PNG / JPEG / WebP / GIF に対応）。`);
      }

      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const path = `${requestId}/${sha256.slice(0, 16)}.${extensionFor(type)}`;
      await deps.storage.put(path, bytes, type);

      const asset = await deps.store.addAsset({
        request_id: requestId,
        kind: 'image',
        slack_file_id: f.id,
        file_name: f.name ?? null,
        mime_type: type,
        size_bytes: bytes.byteLength,
        sha256,
        storage_path: path,
        expires_at: expiresAt,
      });
      assets.push(asset);
    } catch (e) {
      failures.push(e instanceof UserFacingError ? e.message : `${name}: 取り込みに失敗しました。`);
      if (!(e instanceof UserFacingError)) console.error('[ingest] unexpected error', { fileId: f.id, error: String(e) });
    }
  }
  return { assets, failures };
}

async function readLimited(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new UserFacingError('ファイルサイズが上限を超えています。');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
