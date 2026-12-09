import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import zlib from 'node:zlib';

/**
 * SSRF 対策（docs/security-operations.md）。
 * LP の取得では、ブラウザの通信をすべてここで中継し、
 *   1. http / https・標準ポートだけを許可し
 *   2. 名前解決した IP がすべて公開アドレスであることを確かめ
 *   3. 確かめた IP に直接つなぐ（DNS rebinding で検証後に内部 IP へ切り替えられないように）
 * リダイレクトはここで追い、転送先ごとに同じ検証をする（ブラウザに 3xx を返すと、転送先への通信が中継を通らないため）。
 */

const blocked = new BlockList();
// IPv4: 自ホスト・社内網・リンクローカル（クラウドのメタデータ 169.254.169.254 を含む）・CGNAT・検証用・マルチキャスト・予約
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
// IPv6: 未指定・ループバック・IPv4 埋め込み（NAT64 等）・ユニークローカル・リンクローカル・マルチキャスト・文書用・破棄用
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** 公開アドレス（インターネット上の LP として取得してよい宛先）か */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  if (family !== 6) return false;
  const lower = ip.toLowerCase();
  // IPv4 射影アドレス（::ffff:10.0.0.1 など）は IPv4 として判定する
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPublicAddress(mapped[1]!);
  if (/^::ffff:/.test(lower) || /^::\d/.test(lower)) return false;
  return !blocked.check(ip, 'ipv6');
}

export class BlockedUrlError extends Error {}

/** テスト用に検証を緩める設定（本番では使わない） */
export interface GuardPolicy {
  addressAllowed?: (ip: string) => boolean;
  anyPort?: boolean;
}

/** URL の形式を検証する（名前解決の前にできる判定） */
export function checkUrlShape(raw: string, policy: GuardPolicy = {}): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BlockedUrlError('URL として読めません');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new BlockedUrlError(`対応していないスキームです（${u.protocol}）`);
  if (u.username || u.password) throw new BlockedUrlError('ユーザー名・パスワード付きの URL は取得しません');
  if (u.port && !policy.anyPort && !((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80'))) {
    throw new BlockedUrlError(`標準以外のポート（${u.port}）には接続しません`);
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new BlockedUrlError('内部向けのホスト名には接続しません');
  }
  return u;
}

export type Resolver = (host: string) => Promise<string[]>;

const defaultResolver: Resolver = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** ホスト名を解決し、すべての IP が公開アドレスなら最初の IP を返す（1つでも内部 IP なら拒否） */
export async function resolvePublic(host: string, resolver: Resolver = defaultResolver, policy: GuardPolicy = {}): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, '');
  const addrs = isIP(bare) ? [bare] : await resolver(bare).catch(() => [] as string[]);
  if (addrs.length === 0) throw new BlockedUrlError(`ホスト名を解決できません（${host}）`);
  const allowed = policy.addressAllowed ?? isPublicAddress;
  const bad = addrs.find((a) => !allowed(a));
  if (bad) throw new BlockedUrlError(`内部ネットワークのアドレス（${bad}）には接続しません`);
  return addrs[0]!;
}

export interface GuardedResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface GuardedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Buffer | null;
  maxBytes: number;
  timeoutMs: number;
  resolver?: Resolver;
  policy?: GuardPolicy;
}

/** 転送しないリクエストヘッダ（接続先の指定や、別ホストの資格情報になりうるもの） */
const DROP_REQUEST_HEADERS = new Set(['host', 'connection', 'proxy-authorization', 'proxy-connection', 'keep-alive', 'upgrade', 'te', 'trailer', 'transfer-encoding', 'accept-encoding']);
/** ブラウザに返さない応答ヘッダ（中継側で展開・再計算するもの） */
const DROP_RESPONSE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);

/** 検証済みの IP に固定して 1 回だけ取得する（リダイレクトは追わずに 3xx のまま返す） */
export async function guardedFetch(req: GuardedRequest): Promise<GuardedResponse> {
  const u = checkUrlShape(req.url, req.policy);
  const ip = await resolvePublic(u.hostname, req.resolver, req.policy);
  const family = isIP(ip);
  const pinned: LookupFunction = (_hostname, options, cb) => {
    if ((options as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: ip, family }]);
    else cb(null, ip, family);
  };

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQUEST_HEADERS.has(k.toLowerCase())) headers[k] = v;
  headers['accept-encoding'] = 'gzip, deflate, br';

  const mod = u.protocol === 'https:' ? https : http;
  return new Promise<GuardedResponse>((resolve, reject) => {
    const r = mod.request(
      u,
      { method: req.method, headers, lookup: pinned, timeout: req.timeoutMs, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c: Buffer) => {
          total += c.byteLength;
          if (total > req.maxBytes) {
            res.destroy(new BlockedUrlError('応答が大きすぎます'));
            return;
          }
          chunks.push(c);
        });
        res.on('error', reject);
        res.on('end', () => {
          try {
            const raw = Buffer.concat(chunks);
            const body = decode(raw, String(res.headers['content-encoding'] ?? ''), req.maxBytes);
            const out: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) {
              if (v === undefined || DROP_RESPONSE_HEADERS.has(k)) continue;
              out[k] = Array.isArray(v) ? v.join(k === 'set-cookie' ? '\n' : ', ') : v;
            }
            resolve({ status: res.statusCode ?? 502, headers: out, body });
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    r.on('timeout', () => r.destroy(new Error('タイムアウトしました')));
    r.on('error', reject);
    if (req.body && req.body.byteLength > 0) r.write(req.body);
    r.end();
  });
}

function decode(raw: Buffer, encoding: string, maxBytes: number): Buffer {
  const enc = encoding.trim().toLowerCase();
  const opts = { maxOutputLength: maxBytes };
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(raw, opts);
  if (enc === 'deflate') {
    try {
      return zlib.inflateSync(raw, opts);
    } catch {
      return zlib.inflateRawSync(raw, opts);
    }
  }
  if (enc === 'br') return zlib.brotliDecompressSync(raw, opts);
  return raw;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** リダイレクトを最大 maxRedirects 回まで追う。転送先ごとに URL・名前解決の検証をやり直す */
export async function guardedFetchFollow(req: GuardedRequest, maxRedirects = 10): Promise<GuardedResponse & { url: string }> {
  let current = { ...req };
  for (let hop = 0; ; hop++) {
    const res = await guardedFetch(current);
    const location = res.headers['location'];
    if (!REDIRECT_STATUSES.has(res.status) || !location) return { ...res, url: current.url };
    if (hop >= maxRedirects) throw new BlockedUrlError('リダイレクトが多すぎます');
    const next = new URL(location, current.url).toString();
    // 303 と、POST への 301/302 は GET に変える（ブラウザと同じ扱い）
    const toGet = res.status === 303 || ((res.status === 301 || res.status === 302) && current.method === 'POST');
    current = { ...current, url: next, ...(toGet ? { method: 'GET', body: null } : {}) };
  }
}
