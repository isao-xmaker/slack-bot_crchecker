import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../src/features.js';
import { buildReportHtml, escapeHtml, formatJst, riskAfter } from '../src/report/html.js';
import { ChromiumPdfRenderer } from '../src/report/pdf.js';
import type { ReviewOutput } from '../src/review/reviewer.js';
import { describeTarget, reportFilename } from '../src/slack/handler.js';
import { reviewFinding, reviewResult, silentLogger } from './helpers/fixtures.js';

const output = (o: Parameters<typeof reviewResult>[0] = {}): ReviewOutput => ({
  result: reviewResult(o),
  usage: { input: 1, output: 1, total: 2, cacheRead: 0, cacheWrite: 0 },
  model: 'model-x',
  promptVersion: 'v-test',
  durationMs: 1000,
  lawDocumentKeys: [],
});
const meta = { revisionNo: 1, target: 'クライアント：A｜商材区分：化粧品', createdAt: new Date('2026-12-11T04:55:00Z') };

describe('buildReportHtml', () => {
  it('総合・件数・一覧・守り/攻めの表現・全体リライト案・クライアント判断を載せる', () => {
    const html = buildReportHtml(
      output({
        findings: [
          reviewFinding(),
          reviewFinding({
            risk: 'caution',
            location: '画像1 中央',
            quoted_text: '満足度98%',
            handling: 'client_decision',
            client_decision_point: '調査概要を注釈で示せるか',
            if_kept: '根拠がないと優良誤認のおそれ',
            rewrites: [{ style: 'bold', text: '多くの方にご満足いただいています※', risk_after: 'caution', note: '調査資料がある場合のみ' }],
          }),
        ],
      }),
      meta,
    );
    expect(html).toContain('総合：リスク高');
    expect(html).toContain('2026/12/11 13:55'); // 日本時間
    expect(html).toContain('クライアントにご判断いただきたい点');
    expect(html).toContain('調査概要を注釈で示せるか');
    expect(html).toContain('守りの表現');
    expect(html).toContain('攻めの表現');
    expect(html).toContain('調査資料がある場合のみ');
    expect(html).toContain('全体リライト案');
    expect(html).toContain('このまま使う場合');
    expect(html).not.toContain('前回指摘の解消状況');
  });

  it('AI の出力・利用者の入力に含まれるタグをエスケープする', () => {
    const html = buildReportHtml(
      output({
        summary: '<script>alert(1)</script>',
        findings: [reviewFinding({ quoted_text: '<img src=x onerror=alert(1)>', location: '"><b>x</b>' })],
        overall_rewrite: '<iframe src="https://example.com"></iframe>',
      }),
      { ...meta, target: '<b>A社</b>' },
    );
    expect(html).not.toMatch(/<script>|<img |<iframe|<b>/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;b&gt;A社&lt;/b&gt;');
    expect(html).toContain("default-src 'none'"); // CSP
  });

  it('再審査では前回指摘の解消状況を載せ、指摘がなければその旨を書く', () => {
    const html = buildReportHtml(
      output({
        findings: [],
        overall_risk: 'low',
        overall_rewrite: null,
        previous_findings_status: [{ ref: '#1', status: 'resolved', note: '承認効能の範囲に修正された' }],
        revision_summary: '前回の指摘は解消されました。',
      }),
      { ...meta, revisionNo: 2 },
    );
    expect(html).toContain('再審査 第2版');
    expect(html).toContain('前回指摘の解消状況');
    expect(html).toContain('承認効能の範囲に修正された');
    expect(html).toContain('指摘事項はありませんでした');
    expect(html).not.toContain('全体リライト案');
  });

  it('審査対象は1回だけエスケープする（& や < を含む社名）', () => {
    const html = buildReportHtml(output(), { ...meta, target: describeTarget({ client: { name: 'P&G <JP>' } as never, product: null, category: null, media: null }, (s) => s) });
    expect(html).toContain('クライアント：P&amp;G &lt;JP&gt;');
    expect(html).not.toContain('&amp;amp;');
  });

  it('修正を推奨する指摘では、一覧の「どうすると下がるか」にクライアントへの質問を出さない', () => {
    const html = buildReportHtml(
      output({
        findings: [reviewFinding({ handling: 'revise', rewrites: [], suggestions: [], client_decision_point: '「最安値」をこの文脈で使ってよいか' })],
      }),
      meta,
    );
    const list = html.slice(html.indexOf('指摘一覧'), html.indexOf('各指摘の詳細'));
    expect(list).not.toContain('使ってよいか');
  });

  it('escapeHtml', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});

describe('riskAfter / ファイル名', () => {
  it('対応後の見込みは守りの表現のリスク、なければ最も低いもの', () => {
    expect(riskAfter({ rewrites: [] })).toBeNull();
    expect(
      riskAfter({
        rewrites: [
          { style: 'bold', text: 'a', risk_after: 'caution', note: null },
          { style: 'safe', text: 'b', risk_after: 'low', note: null },
        ],
      }),
    ).toBe('low');
    expect(riskAfter({ rewrites: [{ style: 'bold', text: 'a', risk_after: 'caution', note: null }] })).toBe('caution');
  });

  it('ファイル名は日本時間の日時で、再審査は版を付ける', () => {
    const d = new Date('2026-12-11T15:05:00Z'); // 日本時間 12/12 0:05
    expect(formatJst(d)).toBe('2026/12/12 00:05');
    expect(reportFilename(d, 1)).toBe('yakuji-report_20261212-0005.pdf');
    expect(reportFilename(d, 3)).toBe('yakuji-report_20261212-0005_v3.pdf');
  });
});

const chromium = await chromiumAvailable(process.env.CHROMIUM_PATH);

describe.skipIf(!chromium.ok)('ChromiumPdfRenderer（Chromium を使う）', () => {
  it('PDF を作り、HTML に外部の読み込みが紛れていても通信しない', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      res.end('x');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const html = `${buildReportHtml(output(), meta)}<img src="http://127.0.0.1:${port}/a.png"><link rel="stylesheet" href="http://127.0.0.1:${port}/b.css"><script>fetch('http://127.0.0.1:${port}/c')</script>`;
      const pdf = await new ChromiumPdfRenderer({ chromiumPath: process.env.CHROMIUM_PATH }, silentLogger).render(html);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.length).toBeGreaterThan(10_000);
      expect(hits).toBe(0);
    } finally {
      server.close();
    }
  }, 60_000);

  it('期限内に終わらなければ失敗にする（同時実行枠を空けるため）', async () => {
    await expect(new ChromiumPdfRenderer({ chromiumPath: process.env.CHROMIUM_PATH, timeoutMs: 1 }, silentLogger).render('<p>x</p>')).rejects.toThrow();
  }, 30_000);
});
