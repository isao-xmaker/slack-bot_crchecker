import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { VideoProcessor } from '../media/video.js';
import type { ImageInput, VideoInput } from '../review/reviewer.js';
import { UserFacingError } from '../util/errors.js';
import { isSlackFileUrl, screenSlackFiles, sniffImageType, sniffVideoType, type KindLimits, type SlackFileMeta } from './fileValidation.js';

export interface DownloadOptions {
  botToken: string;
  image: KindLimits;
  /** null なら動画は受け付けない */
  video: (KindLimits & { processor: Pick<VideoProcessor, 'process'> }) | null;
  fetchFn?: typeof fetch;
}

export interface DownloadedMaterials {
  images: ImageInput[];
  videos: VideoInput[];
  /** 取り込めなかったファイルと理由 */
  failures: string[];
  /** 取り込めたが一部を審査できないもの（例: 動画の音声） */
  notes: string[];
}

/**
 * Slack の添付ファイルを取得し、実バイトで形式を確かめて審査用に渡す。
 * 画像はメモリ上だけで扱い、動画は一時ファイルに書いてコマと音声に分けた後すぐ消す（元ファイルは Slack に残っている）。
 * 取得できなかったファイルは理由付きで返し、依頼全体は止めない。
 */
export async function downloadMaterials(files: SlackFileMeta[], opts: DownloadOptions): Promise<DownloadedMaterials> {
  const fetchFn = opts.fetchFn ?? fetch;
  const screening = screenSlackFiles(files, { image: opts.image, video: opts.video });
  const out: DownloadedMaterials = { images: [], videos: [], failures: screening.rejected.map((r) => r.reason), notes: [] };

  for (const { file: f, kind } of screening.accepted) {
    const name = f.name ?? f.id;
    try {
      const res = await fetchSlackFile(f, name, opts.botToken, fetchFn);
      if (kind === 'image') {
        const bytes = await readLimited(res, opts.image.maxBytes, name);
        // 申告の MIME ではなく実バイトで判定する（権限不足でログイン画面の HTML が返るケースもここで弾く）
        const type = sniffImageType(bytes);
        if (!type) throw new UserFacingError(`${name}: 画像ファイルとして認識できませんでした（PNG / JPEG / WebP / GIF に対応）。`);
        out.images.push({ label: `画像${out.images.length + 1}: ${name}`, mediaType: type, base64: Buffer.from(bytes).toString('base64') });
      } else {
        const v = opts.video!;
        const dir = await mkdtemp(join(tmpdir(), 'crcheck-video-'));
        try {
          const path = join(dir, 'input');
          await saveLimited(res, path, v.maxBytes, name);
          const { video, notes } = await v.processor.process(path, `動画${out.videos.length + 1}: ${name}`);
          out.videos.push(video);
          out.notes.push(...notes);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
    } catch (e) {
      out.failures.push(e instanceof UserFacingError ? e.message : `${name}: 取り込みに失敗しました。`);
    }
  }
  return out;
}

async function fetchSlackFile(f: SlackFileMeta, name: string, botToken: string, fetchFn: typeof fetch): Promise<Response> {
  const url = f.url_private_download ?? f.url_private;
  // SSRF 対策: トークン付きのリクエストは Slack のファイル配信ホストにだけ送る
  if (!url || !isSlackFileUrl(url)) throw new UserFacingError(`${name}: Slack のファイルURLではないため取得しません。`);
  const res = await fetchFn(url, {
    headers: { Authorization: `Bearer ${botToken}` },
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new UserFacingError(`${name}: ファイルを取得できませんでした（HTTP ${res.status}）。Bot に files:read 権限があるか確認してください。`);
  if (res.url && !isSlackFileUrl(res.url)) throw new UserFacingError(`${name}: 想定外の転送先のため取得を中止しました。`);
  return res;
}

const tooLarge = (name: string) => new UserFacingError(`${name}: ファイルサイズが上限を超えています。`);

async function readLimited(res: Response, maxBytes: number, name: string): Promise<Uint8Array> {
  if (Number(res.headers.get('content-length') ?? '0') > maxBytes) throw tooLarge(name);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of iterateBody(res)) {
    total += chunk.byteLength;
    if (total > maxBytes) throw tooLarge(name);
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** 動画を上限付きで一時ファイルに書き出し、先頭のバイトで動画形式か確かめる */
async function saveLimited(res: Response, path: string, maxBytes: number, name: string): Promise<void> {
  if (Number(res.headers.get('content-length') ?? '0') > maxBytes) throw tooLarge(name);
  const ws = createWriteStream(path, { mode: 0o600 });
  const closed = new Promise<void>((resolve, reject) => {
    ws.on('close', resolve);
    ws.on('error', reject);
  });
  const notVideo = () => new UserFacingError(`${name}: 動画ファイルとして認識できませんでした（MP4 / MOV / WebM に対応）。`);
  let total = 0;
  let head: Uint8Array | null = new Uint8Array(0);
  try {
    for await (const chunk of iterateBody(res)) {
      total += chunk.byteLength;
      if (total > maxBytes) throw tooLarge(name);
      let data = chunk;
      if (head) {
        // 形式の判定に必要な先頭 16 バイトがそろうまで書き出さずにためる
        data = Buffer.concat([head, chunk]);
        if (data.byteLength < 16) {
          head = data;
          continue;
        }
        if (!sniffVideoType(data)) throw notVideo();
        head = null;
      }
      if (!ws.write(data)) await new Promise<void>((r) => ws.once('drain', () => r()));
    }
    if (head) throw notVideo();
  } finally {
    ws.end();
    await closed;
  }
}

async function* iterateBody(res: Response): AsyncGenerator<Uint8Array> {
  if (!res.body) {
    yield new Uint8Array(await res.arrayBuffer());
    return;
  }
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
