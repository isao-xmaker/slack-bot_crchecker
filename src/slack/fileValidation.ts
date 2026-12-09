/** 受け付ける画像形式。拡張子や Slack 申告の MIME ではなく、実バイト列のシグネチャで判定する */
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

/** 受け付ける動画形式（Slack の申告 MIME）。実バイトでも確かめる */
export const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v'] as const;

/** 動画の実バイト判定（MP4 / MOV / M4V は ftyp ボックス、WebM は EBML ヘッダ） */
export function sniffVideoType(bytes: Uint8Array): 'video/mp4' | 'video/quicktime' | 'video/webm' | null {
  const b = bytes;
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!);
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  return null;
}

export type FileKind = 'image' | 'video';

export interface KindLimits {
  maxBytes: number;
  maxCount: number;
}

export interface FileScreening {
  accepted: { file: SlackFileMeta; kind: FileKind }[];
  rejected: { file: SlackFileMeta; reason: string }[];
}

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);

/** ダウンロード前の一次判定（申告値で明らかに対象外のものを落とす） */
export function screenSlackFiles(files: SlackFileMeta[], limits: { image: KindLimits; video: KindLimits | null }): FileScreening {
  const accepted: FileScreening['accepted'] = [];
  const rejected: FileScreening['rejected'] = [];
  const count = { image: 0, video: 0 };
  const supported = limits.video ? 'PNG / JPEG / WebP / GIF 画像と、MP4 / MOV / WebM 動画' : 'PNG / JPEG / WebP / GIF 画像';
  for (const f of files) {
    const name = f.name ?? f.id;
    const kind: FileKind | null = (ALLOWED_IMAGE_TYPES as readonly string[]).includes(f.mimetype ?? '')
      ? 'image'
      : limits.video && (ALLOWED_VIDEO_TYPES as readonly string[]).includes(f.mimetype ?? '')
        ? 'video'
        : null;
    if (!kind) {
      rejected.push({ file: f, reason: `${name}: 未対応の形式です（${f.mimetype ?? f.filetype ?? '不明'}）。${supported}に対応しています。` });
      continue;
    }
    const lim = kind === 'image' ? limits.image : limits.video!;
    const noun = kind === 'image' ? '画像' : '動画';
    if (typeof f.size === 'number' && f.size > lim.maxBytes) {
      rejected.push({ file: f, reason: `${name}: ${noun}のファイルサイズが上限（${mb(lim.maxBytes)}MB）を超えています。` });
      continue;
    }
    if (count[kind] >= lim.maxCount) {
      rejected.push({ file: f, reason: `${name}: 1回の依頼で審査できる${noun}は ${lim.maxCount} ${kind === 'image' ? '枚' : '本'}までです。` });
      continue;
    }
    count[kind]++;
    accepted.push({ file: f, kind });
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
