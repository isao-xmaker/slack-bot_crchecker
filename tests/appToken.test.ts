import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { createSlackApp } from '../src/slack/app.js';
import { AppTokenManager, type RefreshFn } from '../src/slack/appToken.js';
import { silentLogger } from './helpers/fixtures.js';

const storePath = () => join(mkdtempSync(join(tmpdir(), 'crcheck-token-')), 'slack-app-token.json');

function refresher() {
  let n = 0;
  const calls: string[] = [];
  const fn: RefreshFn = async (refreshToken) => {
    calls.push(refreshToken);
    n += 1;
    return { access_token: `xoxe.xapp-1-new${n}`, refresh_token: `xoxe-1-r${n}`, expires_in: 43200 };
  };
  return { fn, calls };
}

const manager = (o: Partial<ConstructorParameters<typeof AppTokenManager>[0]> & { refresh: RefreshFn }) =>
  new AppTokenManager({ initialToken: 'xoxe.xapp-1-env', refreshToken: 'xoxe-1-env', storePath: storePath(), logger: silentLogger, ...o });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AppTokenManager', () => {
  it('失効しないトークン（xapp-）は何もしない', async () => {
    const r = refresher();
    const m = manager({ initialToken: 'xapp-1-static', refreshToken: undefined, refresh: r.fn });
    await m.start();
    expect(m.rotating).toBe(false);
    expect(m.token).toBe('xapp-1-static');
    expect(r.calls).toEqual([]);
  });

  it('xoxe.xapp- で Refresh Token がなければ起動時に止める', async () => {
    const m = manager({ refreshToken: undefined, refresh: refresher().fn });
    await expect(m.start()).rejects.toThrow('SLACK_APP_REFRESH_TOKEN');
  });

  it('初回は起動時にすぐ更新し、新しい Refresh Token を本人だけが読めるファイルに保存する', async () => {
    const r = refresher();
    const path = storePath();
    const m = manager({ storePath: path, refresh: r.fn });
    await m.start();
    m.stop();
    expect(r.calls).toEqual(['xoxe-1-env']);
    expect(m.token).toBe('xoxe.xapp-1-new1');
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    expect(saved).toMatchObject({ access_token: 'xoxe.xapp-1-new1', refresh_token: 'xoxe-1-r1', seed: 'xoxe-1-env' });
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o077).toBe(0);
  });

  it('再起動時は保存した値を使い（使用済みの .env の Refresh Token は使わない）、まだ有効なら更新しない', async () => {
    const path = storePath();
    const first = manager({ storePath: path, refresh: refresher().fn });
    await first.start();
    first.stop();

    const r = refresher();
    const second = manager({ storePath: path, refresh: r.fn });
    await second.start();
    second.stop();
    expect(r.calls).toEqual([]);
    expect(second.token).toBe('xoxe.xapp-1-new1');
  });

  it('.env の Refresh Token を作り直したら、保存した古い値ではなく .env から始める', async () => {
    const path = storePath();
    const first = manager({ storePath: path, refresh: refresher().fn });
    await first.start();
    first.stop();

    const r = refresher();
    const second = manager({ storePath: path, initialToken: 'xoxe.xapp-1-env2', refreshToken: 'xoxe-1-env2', refresh: r.fn });
    await second.start();
    second.stop();
    expect(r.calls).toEqual(['xoxe-1-env2']);
  });

  it('失効の1時間前に自動で更新し続ける', async () => {
    vi.useFakeTimers();
    const r = refresher();
    const m = manager({ refresh: r.fn, now: () => Date.now() });
    await m.start();
    expect(r.calls).toEqual(['xoxe-1-env']);
    await vi.advanceTimersByTimeAsync(10 * 60 * 60 * 1000); // 10時間後（まだ）
    expect(r.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1 * 60 * 60 * 1000 + 1000); // 11時間後（失効の1時間前）
    expect(r.calls).toEqual(['xoxe-1-env', 'xoxe-1-r1']);
    expect(m.token).toBe('xoxe.xapp-1-new2');
    m.stop();
  });

  it('壊れた保存ファイルは無視して .env の値から始める', async () => {
    const path = storePath();
    writeFileSync(path, '{broken');
    const r = refresher();
    const m = manager({ storePath: path, refresh: r.fn });
    await m.start();
    m.stop();
    expect(r.calls).toEqual(['xoxe-1-env']);
    expect(existsSync(path)).toBe(true);
  });

  it('Socket Mode の接続 API に、常に最新のトークンを付ける', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('authorization') ?? '');
      return new Response(JSON.stringify({ ok: true, url: 'wss://example.invalid' }), { headers: { 'content-type': 'application/json' } });
    });
    const r = refresher();
    const m = manager({ refresh: r.fn });
    const env = loadEnv({
      SLACK_BOT_TOKEN: 'xoxb-1',
      SLACK_SIGNING_SECRET: 's',
      SLACK_SOCKET_MODE: 'true',
      SLACK_APP_TOKEN: 'xoxe.xapp-1-env',
      SLACK_APP_REFRESH_TOKEN: 'xoxe-1-env',
      SLACK_CLIENT_ID: 'id',
      SLACK_CLIENT_SECRET: 'secret',
    });
    const app = createSlackApp(env, m);
    // Socket Mode クライアントが接続 URL を取りに行く API（内部の WebClient）を直接呼んで確かめる
    const web = (app as unknown as { receiver: { client: { webClient: { apps: { connections: { open: () => Promise<unknown> } } } } } }).receiver.client.webClient;
    await m.start();
    m.stop();
    await web.apps.connections.open();
    expect(seen.at(-1)).toBe('Bearer xoxe.xapp-1-new1');
  });
});

describe('loadEnv（App-Level Token）', () => {
  const base = { SLACK_BOT_TOKEN: 'xoxb-1', SLACK_SIGNING_SECRET: 's', SLACK_SOCKET_MODE: 'true' };
  it('xapp- と xoxe.xapp- の両方を受け付ける', () => {
    expect(() => loadEnv({ ...base, SLACK_APP_TOKEN: 'xapp-1-a' })).not.toThrow();
    expect(() =>
      loadEnv({ ...base, SLACK_APP_TOKEN: 'xoxe.xapp-1-a', SLACK_APP_REFRESH_TOKEN: 'xoxe-1-r', SLACK_CLIENT_ID: 'i', SLACK_CLIENT_SECRET: 'c' }),
    ).not.toThrow();
  });
  it('xoxe.xapp- なら Refresh Token とクライアント情報の不足を案内する', () => {
    expect(() => loadEnv({ ...base, SLACK_APP_TOKEN: 'xoxe.xapp-1-a' })).toThrow(/SLACK_APP_REFRESH_TOKEN, SLACK_CLIENT_ID, SLACK_CLIENT_SECRET/);
    expect(() =>
      loadEnv({ ...base, SLACK_APP_TOKEN: 'xoxe.xapp-1-a', SLACK_APP_REFRESH_TOKEN: 'xoxb-wrong', SLACK_CLIENT_ID: 'i', SLACK_CLIENT_SECRET: 'c' }),
    ).toThrow('xoxe-1-');
  });
  it('Bot トークンなど別の種類を入れたら、発行場所を案内する', () => {
    expect(() => loadEnv({ ...base, SLACK_APP_TOKEN: 'xoxb-1' })).toThrow('App-Level Tokens');
  });
});
