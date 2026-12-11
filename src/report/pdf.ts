import type { Browser } from 'playwright';
import type { Logger } from '../util/logger.js';

/** HTML を PDF にする（テストではモックに差し替える） */
export interface PdfRenderer {
  render(html: string): Promise<Buffer>;
}

/**
 * Chromium（Playwright）で HTML を PDF にする。
 * レポートの HTML は自分で組み立てたもので外部の読み込みはないが、念のため
 * JavaScript を無効にし、すべての通信を遮断する（AI の出力に紛れたタグから外部へ通信させない）。
 *
 * page.pdf() には Playwright のタイムアウトが効かないため、全体に期限を設け、
 * 期限を過ぎたらブラウザを閉じて失敗にする（LP の取得と共有している同時実行枠を空けるため）。
 */
export class ChromiumPdfRenderer implements PdfRenderer {
  constructor(
    private readonly opts: { chromiumPath?: string | undefined; timeoutMs?: number },
    private readonly logger: Logger,
  ) {}

  async render(html: string): Promise<Buffer> {
    const timeout = this.opts.timeoutMs ?? 30_000;
    const { chromium } = await import('playwright');
    let browser: Browser | null = null;
    let timer: NodeJS.Timeout | undefined;
    let finished = false;
    const total = timeout * 2; // 起動と読み込みにそれぞれ timeout、全体ではその2倍まで
    const close = async () => {
      const b = browser;
      browser = null;
      if (!b) return;
      // 固まったブラウザで close() まで待ち続けないよう、5秒で見切る
      let t: NodeJS.Timeout | undefined;
      await Promise.race([
        b.close().catch((e) => this.logger.warn({ err: String(e) }, 'failed to close chromium')),
        new Promise<void>((r) => {
          t = setTimeout(() => {
            this.logger.warn('chromium did not close in 5s');
            r();
          }, 5000);
        }),
      ]);
      clearTimeout(t);
    };

    const work = (async () => {
      browser = await chromium.launch({
        ...(this.opts.chromiumPath ? { executablePath: this.opts.chromiumPath } : {}),
        args: ['--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>', '--disable-dev-shm-usage'],
        timeout,
      });
      if (finished) {
        // 期限切れのあとに起動が終わった場合は、すぐ閉じる
        await close();
        throw new Error('PDF の作成は期限切れで中止しました');
      }
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
      await context.route('**/*', (route) => route.abort());
      context.setDefaultTimeout(timeout);
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      const pdf = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate:
          '<div style="width:100%;font-size:8px;color:#667085;text-align:center;font-family:sans-serif;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
        margin: { top: '12mm', bottom: '14mm', left: '10mm', right: '10mm' },
      });
      return Buffer.from(pdf);
    })();
    // 期限切れで先に失敗した場合も、あとから来る work の失敗を未処理にしない
    work.catch(() => undefined);

    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`PDF の作成が ${Math.round(total / 1000)} 秒で終わりませんでした`)), total);
    });
    try {
      return await Promise.race([work, deadline]);
    } finally {
      finished = true;
      clearTimeout(timer);
      await close();
    }
  }
}
