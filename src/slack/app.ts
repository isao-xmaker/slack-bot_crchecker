import { App, LogLevel, SocketModeReceiver } from '@slack/bolt';
import type { Env } from '../config/env.js';
import type { AppTokenManager } from './appToken.js';

export function createSlackApp(env: Env, appToken?: AppTokenManager): App {
  const common = {
    token: env.SLACK_BOT_TOKEN,
    // トークン検証（auth.test）を index.ts で明示的に await し、設定ミスを起動時に分かりやすく止める
    deferInitialization: true,
    logLevel: env.LOG_LEVEL === 'debug' || env.LOG_LEVEL === 'trace' ? LogLevel.DEBUG : LogLevel.INFO,
  };

  if (env.SLACK_SOCKET_MODE) {
    // 開発・社内運用向け：公開URL不要
    if (appToken?.rotating) {
      // 12時間で失効するトークン：接続用 API に常に最新のトークンを付ける
      const receiver = new SocketModeReceiver({
        appToken: appToken.token,
        logLevel: common.logLevel,
        installerOptions: { clientOptions: { fetch: appToken.fetch() } },
      });
      return new App({ ...common, receiver });
    }
    return new App({ ...common, socketMode: true, appToken: env.SLACK_APP_TOKEN! });
  }

  // 本番向け：HTTP（Request URL = https://<host>/slack/events）。署名検証は Bolt が行う
  return new App({
    ...common,
    signingSecret: env.SLACK_SIGNING_SECRET,
    port: env.PORT,
    customRoutes: [
      {
        path: '/healthz',
        method: ['GET'],
        handler: (_req, res) => {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('ok');
        },
      },
    ],
  });
}
