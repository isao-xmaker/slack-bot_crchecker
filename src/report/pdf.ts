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
 */
export class ChromiumPdfRenderer implements PdfRenderer {
  constructor(
    private readonly opts: { chromiumPath?: string | undefined; timeoutMs?: number },
    private readonly logger: Logger,
  ) {}

  async render(html: string): Promise<Buffer> {
    const timeout = this.opts.timeoutMs ?? 30_000;
    const { chromium } = await import('playwright');
    const browser: Browser = await chromium.launch({
      ...(this.opts.chromiumPath ? { executablePath: this.opts.chromiumPath } : {}),
      args: ['--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>', '--disable-dev-shm-usage'],
      timeout,
    });
    try {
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
    } finally {
      await browser.close().catch((e) => this.logger.warn({ err: String(e) }, 'failed to close chromium'));
    }
  }
}
