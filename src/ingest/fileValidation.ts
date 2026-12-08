/** MVP で受け付ける画像形式。拡張子や Slack 申告の MIME ではなく、実バイト列のシグネチャで判定する */
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];

export function sniffImageType(bytes: Uint8Array): AllowedImageType | null {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return 'image/png';
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) {
    return 'image/gif';
  }
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // WEBP
  ) {
    return 'image/webp';
  }
  return null;
}

export function extensionFor(type: AllowedImageType): string {
  return { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[type];
}

/** Slack が申告するファイル情報（最小限） */
export interface SlackFileMeta {
  id: string;
  name?: string | undefined;
  mimetype?: string | undefined;
  filetype?: string | undefined;
  size?: number | undefined;
  url_private_download?: string | undefined;
  url_private?: string | undefined;
}

export interface FileScreening {
  accepted: SlackFileMeta[];
  rejected: { file: SlackFileMeta; reason: string }[];
}

/** ダウンロード前の一次判定（申告値で明らかに対象外のものを落とす） */
export function screenSlackFiles(files: SlackFileMeta[], opts: { maxBytes: number; maxFiles: number }): FileScreening {
  const accepted: SlackFileMeta[] = [];
  const rejected: FileScreening['rejected'] = [];
  for (const f of files) {
    const name = f.name ?? f.id;
    if (!f.mimetype || !(ALLOWED_IMAGE_TYPES as readonly string[]).includes(f.mimetype)) {
      rejected.push({ file: f, reason: `${name}: 未対応の形式です（${f.mimetype ?? f.filetype ?? '不明'}）。現在は PNG / JPEG / WebP / GIF 画像に対応しています。` });
      continue;
    }
    if (typeof f.size === 'number' && f.size > opts.maxBytes) {
      rejected.push({ file: f, reason: `${name}: ファイルサイズが上限（${Math.round(opts.maxBytes / 1024 / 1024)}MB）を超えています。` });
      continue;
    }
    if (accepted.length >= opts.maxFiles) {
      rejected.push({ file: f, reason: `${name}: 1回の依頼で審査できる画像は ${opts.maxFiles} 枚までです。` });
      continue;
    }
    accepted.push(f);
  }
  return { accepted, rejected };
}

/**
 * SSRF 対策: Slack のファイル配信ホスト以外へはトークン付きリクエストを送らない。
 */
export function isSlackFileUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  if (u.port && u.port !== '443') return false;
  return u.hostname === 'files.slack.com' || u.hostname.endsWith('.slack.com') || u.hostname.endsWith('.slack-edge.com');
}
