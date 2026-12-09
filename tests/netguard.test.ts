import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BlockedUrlError, checkUrlShape, guardedFetchFollow, isPublicAddress, resolvePublic } from '../src/lp/netguard.js';

describe('isPublicAddress（SSRF 対策）', () => {
  it.each(['93.184.215.14', '8.8.8.8', '2606:4700::6810:84e5'])('公開アドレスは許可: %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254', // クラウドのメタデータ
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fd00::1',
    'fe80::1',
    '::ffff:127.0.0.1', // IPv4 射影
    '::ffff:7f00:1',
    '64:ff9b::a00:1', // NAT64
    'not-an-ip',
  ])('内部・予約アドレスは拒否: %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe('checkUrlShape', () => {
  it('http / https の標準ポートだけを許可する', () => {
    expect(checkUrlShape('https://example.com/lp?a=1').hostname).toBe('example.com');
    expect(checkUrlShape('http://example.com:80/').hostname).toBe('example.com');
  });
  it.each([
    'file:///etc/passwd',
    'ftp://example.com/',
    'https://user:pass@example.com/',
    'https://example.com:8443/',
    'http://localhost/',
    'http://metadata.google.internal/',
    'not a url',
  ])('拒否: %s', (url) => {
    expect(() => checkUrlShape(url)).toThrow(BlockedUrlError);
  });
});

describe('resolvePublic', () => {
  it('名前解決の結果に1つでも内部アドレスがあれば拒否する（DNS の細工対策）', async () => {
    await expect(resolvePublic('lp.example', async () => ['93.184.215.14', '10.0.0.5'])).rejects.toThrow('内部ネットワーク');
    await expect(resolvePublic('lp.example', async () => ['93.184.215.14'])).resolves.toBe('93.184.215.14');
    await expect(resolvePublic('none.example', async () => [])).rejects.toThrow('解決できません');
  });
  it('IP アドレスを直接書いた URL も同じ基準で判定する', async () => {
    await expect(resolvePublic('169.254.169.254')).rejects.toThrow(BlockedUrlError);
    await expect(resolvePublic('[::1]')).rejects.toThrow(BlockedUrlError);
  });
});

describe('guardedFetchFollow', () => {
  // テストでは 127.0.0.1 のサーバーだけを「公開」とみなす
  const policy = { addressAllowed: (ip: string) => ip === '127.0.0.1', anyPort: true };
  let server: http.Server;
  let base: string;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/final' }).end();
      } else if (req.url === '/to-internal') {
        res.writeHead(301, { location: 'http://10.0.0.1/admin' }).end();
      } else if (req.url === '/loop') {
        res.writeHead(302, { location: '/loop' }).end();
      } else if (req.url === '/gzip') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(zlib.gzipSync('<p>圧縮された本文</p>'));
      } else if (req.url === '/big') {
        res.writeHead(200).end(Buffer.alloc(5000));
      } else {
        res.writeHead(200, { 'content-type': 'text/html', 'x-host': String(req.headers.host) }).end(`<p>${req.url}</p>`);
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const get = (path: string, o: { maxBytes?: number } = {}) =>
    guardedFetchFollow({ method: 'GET', url: `${base}${path}`, headers: {}, maxBytes: o.maxBytes ?? 1_000_000, timeoutMs: 5000, policy });

  it('リダイレクトを追い、最終的な URL と本文を返す', async () => {
    const r = await get('/redirect');
    expect(r.url).toBe(`${base}/final`);
    expect(r.body.toString()).toBe('<p>/final</p>');
  });

  it('転送先が内部アドレスなら、途中で止める', async () => {
    await expect(get('/to-internal')).rejects.toThrow('内部ネットワーク');
  });

  it('リダイレクトの回数に上限がある', async () => {
    await expect(get('/loop')).rejects.toThrow('リダイレクトが多すぎます');
  });

  it('圧縮された応答を展開し、ブラウザには展開後の本文を返す', async () => {
    const r = await get('/gzip');
    expect(r.body.toString()).toBe('<p>圧縮された本文</p>');
    expect(r.headers['content-encoding']).toBeUndefined();
  });

  it('応答サイズの上限を超えたら打ち切る', async () => {
    await expect(get('/big', { maxBytes: 1000 })).rejects.toThrow();
  });

  it('既定の設定では、ローカルのサーバーには接続しない', async () => {
    await expect(guardedFetchFollow({ method: 'GET', url: `${base}/`, headers: {}, maxBytes: 1000, timeoutMs: 1000 })).rejects.toThrow(BlockedUrlError);
  });
});
