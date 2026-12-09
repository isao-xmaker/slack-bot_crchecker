import { describe, expect, it } from 'vitest';
import { extractLpUrls, stripLinks } from '../src/lp/urls.js';
import { resolveMaterial } from '../src/slack/thread.js';

describe('extractLpUrls', () => {
  it('Slack のリンク表記から URL を取り出す（表示名つき・& のエスケープにも対応）', () => {
    const text = '薬事チェック\n<https://lp.example.com/a?x=1&amp;y=2|LP はこちら>\n<http://lp2.example.com/>';
    expect(extractLpUrls(text)).toEqual(['https://lp.example.com/a?x=1&y=2', 'http://lp2.example.com/']);
  });
  it('素材の置き場所（Slack・Google Drive など）へのリンクは LP として扱わない', () => {
    const text = '<https://xxx.slack.com/archives/C1/p1> <https://drive.google.com/file/d/1> <https://docs.google.com/a> <https://lp.example.com/>';
    expect(extractLpUrls(text)).toEqual(['https://lp.example.com/']);
  });
  it('同じ URL は1回だけ', () => {
    expect(extractLpUrls('<https://lp.example.com/> <https://lp.example.com/|再掲>')).toHaveLength(1);
  });
});

describe('LP の URL と審査対象コピー', () => {
  it('URL はコピーに含めず、LP として扱う', () => {
    expect(stripLinks('今だけ半額 <https://lp.example.com/|LP>')).toBe('今だけ半額 ');
    const m = resolveMaterial([{ ts: '1', user: 'U1', text: '薬事チェック\n<https://lp.example.com/>\n今だけ半額', files: [] }], ['薬事チェック'], null);
    expect(m.lpUrls).toEqual(['https://lp.example.com/']);
    expect(m.copy).toBe('今だけ半額');
  });
  it('再審査で URL を書かなければ、スレッドで最後に書かれた URL を使う', () => {
    const m = resolveMaterial(
      [
        { ts: '1', user: 'U1', text: '薬事チェック <https://lp.example.com/v1>', files: [] },
        { ts: '2', user: 'U1', text: '修正版です\n新しいコピー', files: [] },
      ],
      ['薬事チェック'],
      null,
    );
    expect(m.lpUrls).toEqual(['https://lp.example.com/v1']);
    expect(m.copy).toBe('新しいコピー');
  });
});

describe('PlaywrightLpCapturer', () => {
  it('内部向けのアドレスは、ブラウザを起動する前に断る', async () => {
    const { PlaywrightLpCapturer } = await import('../src/lp/capture.js');
    const { silentLogger } = await import('./helpers/fixtures.js');
    const cap = new PlaywrightLpCapturer({ viewport: 'mobile', maxScreenshots: 1, maxTextChars: 1000, chromiumPath: '/nonexistent/chromium' }, silentLogger);
    for (const url of ['http://localhost/', 'https://example.com:8443/', 'file:///etc/passwd']) {
      await expect(cap.capture(url, 'LP1')).rejects.toThrow('このアドレスは取得しません');
    }
  });
});
