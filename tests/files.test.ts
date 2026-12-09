import { describe, expect, it } from 'vitest';
import { downloadMaterials } from '../src/slack/files.js';
import type { SlackFileMeta } from '../src/slack/fileValidation.js';
import { PNG_BYTES } from './helpers/fixtures.js';

const file = (o: Partial<SlackFileMeta> = {}): SlackFileMeta => ({
  id: 'F1',
  name: 'banner.png',
  mimetype: 'image/png',
  filetype: 'png',
  size: PNG_BYTES.byteLength,
  url_private_download: 'https://files.slack.com/files-pri/T1-F1/download/banner.png',
  ...o,
});

function fetchReturning(body: Uint8Array | string, init: { status?: number; url?: string } = {}) {
  const calls: { url: string; auth: string | null }[] = [];
  const fn = (async (url: string | URL | Request, req?: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(req?.headers).get('authorization') });
    const res = new Response(body, { status: init.status ?? 200 });
    Object.defineProperty(res, 'url', { value: init.url ?? String(url) });
    return res;
  }) as typeof fetch;
  return { fn, calls };
}

const opts = (fetchFn: typeof fetch) => ({ botToken: 'xoxb-test', image: { maxBytes: 1024, maxCount: 5 }, video: null, fetchFn });

describe('downloadMaterials（画像）', () => {
  it('Slack のファイルを Bot トークン付きで取得し、実バイトで形式を判定する', async () => {
    const { fn, calls } = fetchReturning(PNG_BYTES);
    const r = await downloadMaterials([file()], opts(fn));
    expect(r.failures).toEqual([]);
    expect(r.images).toEqual([{ label: '画像1: banner.png', mediaType: 'image/png', base64: Buffer.from(PNG_BYTES).toString('base64') }]);
    expect(calls[0]!.auth).toBe('Bearer xoxb-test');
  });

  it('Slack 以外の URL にはトークンを送らない（SSRF 対策）', async () => {
    const { fn, calls } = fetchReturning(PNG_BYTES);
    const r = await downloadMaterials([file({ url_private_download: 'https://evil.example.com/a.png' })], opts(fn));
    expect(calls).toHaveLength(0);
    expect(r.images).toHaveLength(0);
    expect(r.failures[0]).toContain('Slack のファイルURLではない');
  });

  it('Slack 以外へ転送されたら中止する', async () => {
    const { fn } = fetchReturning(PNG_BYTES, { url: 'https://evil.example.com/a.png' });
    const r = await downloadMaterials([file()], opts(fn));
    expect(r.failures[0]).toContain('転送先');
  });

  it('画像でない内容（権限不足時のログイン画面など）は弾き、他の画像の審査は続ける', async () => {
    let n = 0;
    const fn = (async (url: string) => {
      const res = new Response(n++ === 0 ? '<html>login</html>' : PNG_BYTES);
      Object.defineProperty(res, 'url', { value: url });
      return res;
    }) as unknown as typeof fetch;
    const r = await downloadMaterials([file({ id: 'F1', name: 'a.png' }), file({ id: 'F2', name: 'b.png' })], opts(fn));
    expect(r.images.map((i: { label: string }) => i.label)).toEqual(['画像1: b.png']);
    expect(r.failures[0]).toContain('a.png');
  });

  it('実際のサイズが上限を超えたら読み込みを止める', async () => {
    const { fn } = fetchReturning(new Uint8Array(2048));
    const r = await downloadMaterials([file({ size: 10 })], opts(fn));
    expect(r.failures[0]).toContain('上限');
  });

  it('HTTP エラーは権限の確認を案内する', async () => {
    const { fn } = fetchReturning('', { status: 403 });
    const r = await downloadMaterials([file()], opts(fn));
    expect(r.failures[0]).toContain('files:read');
  });
});
