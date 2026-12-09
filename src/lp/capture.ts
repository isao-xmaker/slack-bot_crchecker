import type { Browser, BrowserContext, Route } from 'playwright';
import type { LpInput } from '../review/reviewer.js';
import { UserFacingError } from '../util/errors.js';
import type { Logger } from '../util/logger.js';
import { BlockedUrlError, checkUrlShape, guardedFetchFollow, type Resolver } from './netguard.js';

export interface LpOptions {
  viewport: 'mobile' | 'desktop';
  /** 撮影する枚数の上限（縦に分割したスクリーンショットの数） */
  maxScreenshots: number;
  /** 本文テキストの上限（文字） */
  maxTextChars: number;
  /** Chromium の実行ファイル（未指定なら Playwright の既定） */
  chromiumPath?: string | undefined;
  /** テスト用：名前解決の差し替え */
  resolver?: Resolver;
}

/** LP を取得して審査用の素材（分割スクリーンショット＋本文テキスト）にする（テストではモックに差し替える） */
export interface LpCapturer {
  capture(url: string, label: string): Promise<{ lp: LpInput; notes: string[] }>;
}

const VIEWPORTS = {
  // SNS 広告の遷移先はスマートフォンで見られることが多いため既定はスマートフォン表示
  mobile: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    // 1枚 780×1560px（Claude が縮小しない大きさ）
    tileHeight: 780,
  },
  desktop: {
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    userAgent: undefined,
    tileHeight: 1200,
  },
} as const;

/**
 * ページ内で実行するスクリプト。関数ではなく文字列で渡す
 * （開発時に使う tsx が関数へ補助コードを差し込み、ブラウザ側で動かなくなるのを避けるため）。
 */
// 遅延読み込みの画像を表示させるため、一度下までスクロールしてから先頭に戻る
const SCROLL_THROUGH = (limit: number) => `(async () => {
  const limit = ${Math.floor(limit)};
  for (let y = 0; y < Math.min(document.documentElement.scrollHeight, limit); y += window.innerHeight * 0.8) {
    window.scrollTo(0, y);
    await new Promise((r) => setTimeout(r, 120));
  }
  window.scrollTo(0, 0);
})()`;
const READ_PAGE = `({
  title: document.title,
  height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
  text: document.body ? document.body.innerText : '',
})`;

/** 1ページの取得で許す通信の上限 */
const MAX_REQUESTS = 400;
const MAX_TOTAL_BYTES = 80 * 1024 * 1024;
const MAX_RESOURCE_BYTES = 20 * 1024 * 1024;
const NAV_TIMEOUT_MS = 45_000;

export class PlaywrightLpCapturer implements LpCapturer {
  constructor(
    private readonly opts: LpOptions,
    private readonly logger: Logger,
  ) {}

  async capture(url: string, label: string): Promise<{ lp: LpInput; notes: string[] }> {
    try {
      checkUrlShape(url);
    } catch (e) {
      throw new UserFacingError(`${label}: このアドレスは取得しません（${(e as Error).message}）。`);
    }

    const { chromium } = await import('playwright');
    let browser: Browser;
    try {
      browser = await chromium.launch({
        ...(this.opts.chromiumPath ? { executablePath: this.opts.chromiumPath } : {}),
        args: [
          // 中継（route）を通らない通信は、存在しないプロキシに向けて失敗させる（多重の防御）
          '--proxy-server=http://127.0.0.1:9',
          '--proxy-bypass-list=<-loopback>',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
          '--disable-dev-shm-usage',
        ],
      });
    } catch (e) {
      this.logger.error({ err: e instanceof Error ? e.message : String(e) }, 'failed to launch chromium');
      throw new UserFacingError(`${label}: LP を開くためのブラウザを起動できませんでした。管理者に連絡してください。`);
    }

    try {
      const vp = VIEWPORTS[this.opts.viewport];
      const context = await browser.newContext({
        viewport: vp.viewport,
        deviceScaleFactor: vp.deviceScaleFactor,
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
        ...(vp.userAgent ? { userAgent: vp.userAgent } : {}),
        locale: 'ja-JP',
        timezoneId: 'Asia/Tokyo',
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const guard = this.installGuard(context);
      const page = await context.newPage();

      // 計測用 URL などのリダイレクトを先に解決してから開く（ページ内の相対パスを正しい場所で解決させるため）
      let target: string;
      try {
        target = (
          await guardedFetchFollow({ method: 'GET', url, headers: {}, maxBytes: MAX_RESOURCE_BYTES, timeoutMs: 20_000, ...(this.opts.resolver ? { resolver: this.opts.resolver } : {}) })
        ).url;
      } catch (e) {
        if (e instanceof BlockedUrlError) throw new UserFacingError(`${label}: このアドレスは取得しません（${e.message}）。`);
        this.logger.warn({ err: e instanceof Error ? e.message : String(e) }, 'lp prefetch failed');
        throw new UserFacingError(`${label}: LP を開けませんでした（接続できない、または時間切れ）。URL を確認してください。`);
      }

      let res;
      try {
        res = await page.goto(target, { waitUntil: 'load', timeout: NAV_TIMEOUT_MS });
      } catch (e) {
        const blockedReason = guard.blockedReasons.get(target) ?? guard.firstBlockedDocument;
        if (blockedReason) throw new UserFacingError(`${label}: このアドレスは取得しません（${blockedReason}）。`);
        this.logger.warn({ err: e instanceof Error ? e.message : String(e) }, 'lp navigation failed');
        throw new UserFacingError(`${label}: LP を開けませんでした（時間切れ、またはアクセスできないページ）。URL を確認してください。`);
      }
      if (!res) throw new UserFacingError(`${label}: LP を開けませんでした。`);
      const status = res.status();
      if (status === 401 || status === 403) {
        throw new UserFacingError(`${label}: LP にアクセス制限（HTTP ${status}）がかかっているため開けません。公開前の LP は、公開後に依頼するか、制限を外したテスト用 URL を使ってください。`);
      }
      if (status >= 400) throw new UserFacingError(`${label}: LP を開けませんでした（HTTP ${status}）。URL を確認してください。`);
      const contentType = (await res.allHeaders())['content-type'] ?? '';
      if (!/text\/html|application\/xhtml/i.test(contentType)) {
        throw new UserFacingError(`${label}: Web ページ（HTML）ではないため LP として審査できません（${contentType || '形式不明'}）。`);
      }

      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      const maxHeight = vp.tileHeight * this.opts.maxScreenshots;
      await page.evaluate(SCROLL_THROUGH(maxHeight));
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
      await page.waitForTimeout(500);

      const info = (await page.evaluate(READ_PAGE)) as { title: string; height: number; text: string };

      const covered = Math.min(info.height, maxHeight);
      const screenshots: LpInput['screenshots'] = [];
      for (let y = 0; y < covered; y += vp.tileHeight) {
        const h = Math.min(vp.tileHeight, covered - y);
        if (h < 40) break;
        const buf = await page.screenshot({ type: 'jpeg', quality: 80, fullPage: true, clip: { x: 0, y, width: vp.viewport.width, height: h } });
        screenshots.push({ fromY: y, toY: y + h, mediaType: 'image/jpeg', base64: buf.toString('base64') });
      }

      const text = info.text.replace(/\n{3,}/g, '\n\n').trim();
      const textTruncated = text.length > this.opts.maxTextChars;
      const notes: string[] = [];
      if (covered < info.height) {
        notes.push(`${label}: ページが長いため、画像で確認したのは上から約${Math.round(covered)}px（全体の${Math.round((covered / info.height) * 100)}%）までです。それより下は本文テキストだけで審査します。`);
      }
      if (textTruncated) notes.push(`${label}: 本文が長いため、先頭 ${this.opts.maxTextChars} 文字までを審査します。`);

      return {
        lp: {
          label,
          url,
          finalUrl: page.url(),
          title: info.title,
          viewport: this.opts.viewport,
          pageHeight: info.height,
          screenshots,
          text: textTruncated ? text.slice(0, this.opts.maxTextChars) : text,
          textTruncated,
        },
        notes,
      };
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  /** ブラウザのすべての HTTP 通信を guardedFetch で中継する */
  private installGuard(context: BrowserContext) {
    const state = { requests: 0, bytes: 0, blockedReasons: new Map<string, string>(), firstBlockedDocument: null as string | null };
    void context.routeWebSocket(/.*/, (ws) => void ws.close());
    void context.route('**/*', async (route: Route) => {
      const req = route.request();
      const isDocument = req.resourceType() === 'document';
      if (++state.requests > MAX_REQUESTS || state.bytes > MAX_TOTAL_BYTES) {
        await route.abort('blockedbyclient').catch(() => undefined);
        return;
      }
      try {
        const r = await guardedFetchFollow({
          method: req.method(),
          url: req.url(),
          headers: await req.allHeaders(),
          body: req.postDataBuffer(),
          maxBytes: MAX_RESOURCE_BYTES,
          timeoutMs: 20_000,
          ...(this.opts.resolver ? { resolver: this.opts.resolver } : {}),
        });
        state.bytes += r.body.byteLength;
        await route.fulfill({ status: r.status, headers: r.headers, body: r.body });
      } catch (e) {
        if (e instanceof BlockedUrlError) {
          state.blockedReasons.set(req.url(), e.message);
          if (isDocument && !state.firstBlockedDocument) state.firstBlockedDocument = e.message;
          this.logger.warn({ url: safeForLog(req.url()), reason: e.message }, 'lp request blocked');
        }
        await route.abort(e instanceof BlockedUrlError ? 'blockedbyclient' : 'failed').catch(() => undefined);
      }
    });
    return state;
  }
}

/** ログにはクエリ文字列（トークン等を含みうる）を残さない */
function safeForLog(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(invalid url)';
  }
}
