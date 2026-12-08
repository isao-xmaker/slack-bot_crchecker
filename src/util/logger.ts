import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  // Slack トークン・APIキー・素材本文がログへ漏れないようにする
  redact: {
    paths: [
      '*.token',
      '*.botToken',
      '*.authorization',
      '*.Authorization',
      'headers.authorization',
      '*.apiKey',
      '*.image_url',
      '*.dataUrl',
    ],
    censor: '[REDACTED]',
  },
  ...(process.env.NODE_ENV === 'production'
    ? {}
    : { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss' } } }),
});

export type Logger = typeof logger;
