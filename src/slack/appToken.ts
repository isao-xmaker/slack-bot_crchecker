import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Logger } from '../util/logger.js';

/*
 * Socket Mode の App-Level Token（xapp-）の管理。
 * Slack のアプリでトークンのローテーションが有効だと、トークンは `xoxe.xapp-` で始まり 12 時間で失効する。
 * その場合は Refresh Token（xoxe-1-）で新しいトークンを取得し続ける必要がある。
 * - 新しい Refresh Token を受け取ると古いものは使えなくなるため、毎回ファイルに保存する（DATA_DIR、.gitignore 済み）
 * - 再起動時は、保存したファイルの値を .env の値より優先する。
 *   ただし .env の Refresh Token が書き換えられていたら（トークンを作り直した）、.env の値から始め直す
 */

export function isRotatingAppToken(token: string): boolean {
  return token.startsWith('xoxe.xapp-');
}

interface StoredToken {
  access_token: string;
  refresh_token: string;
  /** 失効時刻（ミリ秒） */
  expires_at: number;
  /** この更新の連鎖を始めた .env の Refresh Token（.env が書き換えられたかの判定用） */
  seed: string;
}

/** oauth.v2.access の refresh_token グラント（テストでは差し替える） */
export type RefreshFn = (refreshToken: string) => Promise<{ access_token?: string; refresh_token?: string; expires_in?: number }>;

export interface AppTokenOptions {
  initialToken: string;
  refreshToken: string | undefined;
  storePath: string;
  refresh: RefreshFn;
  logger: Logger;
  /** 失効のこれだけ前に更新する（ミリ秒） */
  refreshMarginMs?: number;
  now?: () => number;
}

export class AppTokenManager {
  private state: StoredToken | null;
  private current: string;
  private timer: NodeJS.Timeout | undefined;
  private readonly margin: number;
  private readonly now: () => number;

  constructor(private readonly opts: AppTokenOptions) {
    this.margin = opts.refreshMarginMs ?? 60 * 60 * 1000;
    this.now = opts.now ?? Date.now;
    this.current = opts.initialToken;
    this.state = null;
    if (!isRotatingAppToken(opts.initialToken)) return; // 失効しないトークン（xapp-）はそのまま使う
    const saved = this.load();
    if (saved && (!opts.refreshToken || saved.seed === opts.refreshToken)) {
      this.state = saved;
      this.current = saved.access_token;
    } else if (opts.refreshToken) {
      // .env の値から始める（初回、またはトークンを作り直した）。失効時刻が分からないので、起動時にすぐ更新する
      this.state = { access_token: opts.initialToken, refresh_token: opts.refreshToken, expires_at: 0, seed: opts.refreshToken };
    }
  }

  /** 現在有効なトークン */
  get token(): string {
    return this.current;
  }

  get rotating(): boolean {
    return isRotatingAppToken(this.current);
  }

  /**
   * ローテーションするトークンなら、必要に応じて更新し、以後は失効前に自動で更新し続ける。
   * 起動時に1回呼ぶ。Refresh Token がない場合は例外（12 時間で止まるため）。
   */
  async start(): Promise<void> {
    if (!this.rotating) return;
    if (!this.state) {
      throw new Error(
        'SLACK_APP_TOKEN が xoxe.xapp- で始まる（12時間で失効する）トークンです。自動更新のため SLACK_APP_REFRESH_TOKEN（xoxe-1-…）・SLACK_CLIENT_ID・SLACK_CLIENT_SECRET を設定してください（docs/slack-app-setup.md）。',
      );
    }
    if (this.state.expires_at - this.margin <= this.now()) await this.refreshNow();
    this.schedule();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async refreshNow(): Promise<void> {
    if (!this.state) throw new Error('Refresh Token がないため App-Level Token を更新できません');
    const res = await this.opts.refresh(this.state.refresh_token);
    if (!res.access_token || !res.refresh_token || !res.expires_in) {
      throw new Error('App-Level Token の更新に失敗しました（Slack の応答にトークンがありません）');
    }
    this.state = { ...this.state, access_token: res.access_token, refresh_token: res.refresh_token, expires_at: this.now() + res.expires_in * 1000 };
    this.current = res.access_token;
    // 古い Refresh Token はもう使えないので、必ず保存する
    await this.save(this.state);
    this.opts.logger.info({ expiresAt: new Date(this.state.expires_at).toISOString() }, 'Slack app-level token refreshed');
  }

  private schedule(): void {
    this.stop();
    if (!this.state) return;
    const wait = Math.max(this.state.expires_at - this.margin - this.now(), 60_000);
    this.timer = setTimeout(() => {
      this.refreshNow()
        .catch((e) => this.opts.logger.error({ err: e instanceof Error ? e.message : String(e) }, 'failed to refresh Slack app-level token; retrying in 5 minutes'))
        .finally(() => {
          // 失敗したら 5 分後に再試行（失効までは 1 時間の余裕がある）
          if (this.state && this.state.expires_at - this.margin <= this.now()) {
            this.timer = setTimeout(() => this.schedule(), 5 * 60_000);
            this.timer.unref();
          } else {
            this.schedule();
          }
        });
    }, wait);
    this.timer.unref();
  }

  private load(): StoredToken | null {
    if (!existsSync(this.opts.storePath)) return null;
    try {
      const v = JSON.parse(readFileSync(this.opts.storePath, 'utf8')) as Partial<StoredToken>;
      if (typeof v.access_token === 'string' && typeof v.refresh_token === 'string' && typeof v.expires_at === 'number' && typeof v.seed === 'string') {
        return { access_token: v.access_token, refresh_token: v.refresh_token, expires_at: v.expires_at, seed: v.seed };
      }
    } catch {
      // 壊れていれば .env の値から始める
    }
    this.opts.logger.warn({ path: this.opts.storePath }, 'ignoring unreadable app token file');
    return null;
  }

  private async save(s: StoredToken): Promise<void> {
    await mkdir(dirname(this.opts.storePath), { recursive: true });
    const tmp = `${this.opts.storePath}.tmp`;
    await writeFile(tmp, JSON.stringify(s), { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, this.opts.storePath);
    await chmod(this.opts.storePath, 0o600).catch(() => undefined);
  }

  /**
   * Socket Mode の接続用 API（apps.connections.open）に、常に最新のトークンを付けるための fetch。
   * Socket Mode のクライアントは起動時のトークンを持ち続けるため、ここで差し替える。
   */
  fetch(base?: typeof fetch): typeof fetch {
    return (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${this.current}`);
      return (base ?? globalThis.fetch)(input, { ...init, headers });
    };
  }
}
