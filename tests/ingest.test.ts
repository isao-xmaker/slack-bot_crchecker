import { describe, expect, it } from 'vitest';
import { ingestSlackFiles } from '../src/ingest/slackFiles.js';
import { MemoryStore } from './helpers/memoryStore.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function deps(body: Uint8Array | string, status = 200, finalUrl = 'https://files.slack.com/x') {
  const store = new MemoryStore();
  const saved: { path: string; type: string }[] = [];
  const requested: { url: string; auth: string | null }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    requested.push({ url, auth: new Headers(init.headers).get('authorization') });
    const res = new Response(typeof body === 'string' ? body : Buffer.from(body), { status });
    Object.defineProperty(res, 'url', { value: finalUrl });
    return res;
  }) as unknown as typeof fetch;
  return {
    store,
    saved,
    requested,
    d: {
      store,
      storage: { put: async (path: string, _b: Uint8Array, type: string) => void saved.push({ path, type }), get: async () => new Uint8Array(), remove: async () => {} },
      botToken: 'xoxb-test',
      maxBytes: 1000,
      retentionDays: 30,
      fetchFn,
    },
  };
}

describe('ingestSlackFiles', () => {
  it('Slack から取得した画像を検証して保存し、保存期限を付けて記録する', async () => {
    const t = deps(PNG);
    const r = await ingestSlackFiles(t.d, 'req1', [{ id: 'F1', name: 'a.png', url_private_download: 'https://files.slack.com/a.png' }]);
    expect(r.failures).toEqual([]);
    expect(r.assets).toHaveLength(1);
    expect(r.assets[0]).toMatchObject({ mime_type: 'image/png', size_bytes: PNG.length, slack_file_id: 'F1' });
    expect(r.assets[0]!.expires_at).toBeTruthy();
    expect(t.saved[0]!.path).toMatch(/^req1\/[0-9a-f]{16}\.png$/);
    expect(t.requested[0]!.auth).toBe('Bearer xoxb-test');
  });

  it('Slack 以外の URL にはトークンを送らない（SSRF 対策）', async () => {
    const t = deps(PNG);
    const r = await ingestSlackFiles(t.d, 'req1', [{ id: 'F1', url_private_download: 'https://evil.example/a.png' }]);
    expect(r.assets).toHaveLength(0);
    expect(t.requested).toHaveLength(0);
    expect(r.failures[0]).toContain('Slack のファイルURLではない');
  });

  it('転送先が Slack 外になった場合は破棄する', async () => {
    const t = deps(PNG, 200, 'https://evil.example/a.png');
    const r = await ingestSlackFiles(t.d, 'req1', [{ id: 'F1', url_private_download: 'https://files.slack.com/a.png' }]);
    expect(r.assets).toHaveLength(0);
    expect(t.saved).toHaveLength(0);
  });

  it('画像でない内容（権限不足時のログインHTMLなど）は保存しない', async () => {
    const t = deps('<!DOCTYPE html><html>login</html>');
    const r = await ingestSlackFiles(t.d, 'req1', [{ id: 'F1', name: 'a.png', url_private_download: 'https://files.slack.com/a.png' }]);
    expect(r.assets).toHaveLength(0);
    expect(r.failures[0]).toContain('画像ファイルとして認識できません');
  });

  it('サイズ上限を超えたら読み込みを打ち切る', async () => {
    const big = new Uint8Array(2000);
    big.set(PNG);
    const t = deps(big);
    const r = await ingestSlackFiles(t.d, 'req1', [{ id: 'F1', url_private_download: 'https://files.slack.com/a.png' }]);
    expect(r.assets).toHaveLength(0);
    expect(r.failures[0]).toContain('上限');
  });

  it('HTTP エラーは権限の確認を促す', async () => {
    const t = deps('', 403);
    const r = await ingestSlackFiles(t.d, 'req1', [{ id: 'F1', url_private_download: 'https://files.slack.com/a.png' }]);
    expect(r.failures[0]).toContain('files:read');
  });
});
