import type { ImageInput } from '../review/reviewer.js';
import { UserFacingError } from '../util/errors.js';
import { isSlackFileUrl, screenSlackFiles, sniffImageType, type SlackFileMeta } from './fileValidation.js';

export interface DownloadOptions {
  botToken: string;
  maxBytes: number;
  maxFiles: number;
  fetchFn?: typeof fetch;
}

/**
 * Slack の添付画像を取得し、実バイトで形式を確かめて審査用に渡す。
 * 画像はどこにも保存しない（Slack に残っている）。取得できなかったファイルは理由付きで返し、依頼全体は止めない。
 */
export async function downloadImages(files: SlackFileMeta[], opts: DownloadOptions): Promise<{ images: ImageInput[]; failures: string[] }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const screening = screenSlackFiles(files, { maxBytes: opts.maxBytes, maxFiles: opts.maxFiles });
  const failures = screening.rejected.map((r) => r.reason);
  const images: ImageInput[] = [];

  for (const f of screening.accepted) {
    const name = f.name ?? f.id;
    try {
      const url = f.url_private_download ?? f.url_private;
      // SSRF 対策: トークン付きのリクエストは Slack のファイル配信ホストにだけ送る
      if (!url || !isSlackFileUrl(url)) throw new UserFacingError(`${name}: Slack のファイルURLではないため取得しません。`);

      const res = await fetchFn(url, {
        headers: { Authorization: `Bearer ${opts.botToken}` },
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new UserFacingError(`${name}: ファイルを取得できませんでした（HTTP ${res.status}）。Bot に files:read 権限があるか確認してください。`);
      if (res.url && !isSlackFileUrl(res.url)) throw new UserFacingError(`${name}: 想定外の転送先のため取得を中止しました。`);

      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > opts.maxBytes) throw new UserFacingError(`${name}: ファイルサイズが上限を超えています。`);
      const bytes = await readLimited(res, opts.maxBytes, name);

      // 申告の MIME ではなく実バイトで判定する（権限不足でログイン画面の HTML が返るケースもここで弾く）
      const type = sniffImageType(bytes);
      if (!type) throw new UserFacingError(`${name}: 画像ファイルとして認識できませんでした（PNG / JPEG / WebP / GIF に対応）。`);

      images.push({ label: `画像${images.length + 1}: ${name}`, mediaType: type, base64: Buffer.from(bytes).toString('base64') });
    } catch (e) {
      failures.push(e instanceof UserFacingError ? e.message : `${name}: 取り込みに失敗しました。`);
    }
  }
  return { images, failures };
}

async function readLimited(res: Response, maxBytes: number, name: string): Promise<Uint8Array> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new UserFacingError(`${name}: ファイルサイズが上限を超えています。`);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new UserFacingError(`${name}: ファイルサイズが上限を超えています。`);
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
