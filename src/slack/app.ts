import { App, LogLevel } from '@slack/bolt';
import type { Env } from '../config/env.js';

export function createSlackApp(env: Env): App {
  const common = {
    token: env.SLACK_BOT_TOKEN,
    // トークン検証（auth.test）を index.ts で明示的に await し、設定ミスを起動時に分かりやすく止める
    deferInitialization: true,
    logLevel: env.LOG_LEVEL === 'debug' || env.LOG_LEVEL === 'trace' ? LogLevel.DEBUG : LogLevel.INFO,
  };

  if (env.SLACK_SOCKET_MODE) {
    // 開発・社内運用向け：公開URL不要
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
