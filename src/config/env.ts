import { z } from 'zod';

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );

const bool = z
  .string()
  .optional()
  .transform((v) => (v ?? '').toLowerCase() === 'true');

const EnvSchema = z.object({
  SLACK_BOT_TOKEN: z.string().startsWith('xoxb-'),
  SLACK_SIGNING_SECRET: z.string().min(1),
  SLACK_APP_TOKEN: z.string().optional(),
  /** App-Level Token のローテーションが有効なアプリ（トークンが xoxe.xapp- で始まる）の場合のみ */
  SLACK_APP_REFRESH_TOKEN: z.string().optional(),
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  SLACK_SOCKET_MODE: bool,
  PORT: z.coerce.number().int().positive().default(3000),
  SLACK_REVIEW_CHANNEL_IDS: csv,
  SLACK_TRIGGER_KEYWORDS: csv,

  /** 未設定なら SDK の既定（`ant auth login` のプロファイル等）を使う。サーバー運用では設定する */
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  CLAUDE_MODEL: z.string().min(1).default('claude-opus-5-5'),
  CLAUDE_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('high'),
  /** 1回の審査に添付する法令・ガイドライン資料の上限 */
  MAX_LAW_DOCUMENTS: z.coerce.number().int().min(0).max(50).default(20),

  /** クライアント・チャンネル設定（channels.yml, clients/*.yml）の置き場所 */
  CONFIG_DIR: z.string().min(1).default('config'),
  /** 法令・ガイドライン（documents.json, files/）の置き場所 */
  KNOWLEDGE_DIR: z.string().min(1).default('knowledge'),
  /** 審査ログ・フィードバックログ（JSON Lines）の出力先 */
  DATA_DIR: z.string().min(1).default('data'),

  REVIEW_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  /** 停止の合図（SIGTERM）から、実行中の審査を待つ秒数。Render のディスク付きサービスは 30 秒で強制終了されるため既定 20 */
  SHUTDOWN_GRACE_SECONDS: z.coerce.number().int().min(0).max(600).default(20),
  // Claude API の画像上限は 1枚 base64 で 10MB（元データで約 7.5MB）
  MAX_FILE_SIZE_MB: z.coerce.number().positive().max(7.5).default(7),
  // 1リクエストの画像が 20 枚を超えると解像度の上限が厳しくなるため 20 枚まで
  MAX_FILES_PER_REQUEST: z.coerce.number().int().min(1).max(20).default(10),
  EXTERNAL_AI_SENDING_APPROVED: bool,

  /** 動画：1回の依頼で受け付ける本数（0 なら動画は扱わない） */
  MAX_VIDEOS_PER_REQUEST: z.coerce.number().int().min(0).max(5).default(2),
  VIDEO_MAX_SIZE_MB: z.coerce.number().positive().max(1000).default(200),
  VIDEO_MAX_SECONDS: z.coerce.number().int().min(1).max(600).default(180),
  /** 動画1本から切り出すコマの上限（先頭と末尾を含めて均等に。1秒より細かくはしない） */
  VIDEO_MAX_FRAMES: z.coerce.number().int().min(1).max(60).default(24),
  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  /** 音声の文字起こし。none なら動画のナレーションは審査しない（社内確認のうえで openai にする） */
  TRANSCRIBE_PROVIDER: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.enum(['none', 'openai']).default('none')),
  OPENAI_API_KEY: z.string().min(1).optional(),
  TRANSCRIBE_MODEL: z.string().min(1).default('gpt-transcribe'),

  /** LP：1回の依頼で取得する URL の上限（0 なら LP は扱わない） */
  MAX_LP_URLS: z.coerce.number().int().min(0).max(3).default(2),
  /** LP を開く画面（SNS 広告の遷移先はスマートフォン表示が多いため既定は mobile） */
  LP_VIEWPORT: z.enum(['mobile', 'desktop']).default('mobile'),
  LP_MAX_SCREENSHOTS: z.coerce.number().int().min(1).max(40).default(20),
  LP_MAX_TEXT_CHARS: z.coerce.number().int().min(1000).max(200_000).default(40_000),
  /** 起動時に release-notes/ のお知らせを参加チャンネルに投稿する（false で無効） */
  ANNOUNCE_UPDATES: z
    .string()
    .optional()
    .transform((v) => (v ?? '').trim() === '' || v!.toLowerCase() === 'true'),
  /** この日数より前のお知らせは投稿しない（新しい環境で古いお知らせを流さないため） */
  ANNOUNCE_MAX_AGE_DAYS: z.coerce.number().int().min(0).max(365).default(14),
  RELEASE_NOTES_DIR: z.string().min(1).default('release-notes'),
  /** 審査結果のレポート（PDF）をスレッドに添付する（false で無効。Chromium と Slack の files:write が必要） */
  REPORT_PDF: z
    .string()
    .optional()
    .transform((v) => (v ?? '').trim() === '' || v!.toLowerCase() === 'true'),
  /** Chromium の実行ファイル（未指定なら Playwright がインストールしたもの） */
  CHROMIUM_PATH: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type Env = z.infer<typeof EnvSchema> & {
  maxFileSizeBytes: number;
};

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`環境変数の設定に誤りがあります:\n${issues}\n.env.example を参照してください。`);
  }
  const env = parsed.data;
  if (env.SLACK_SOCKET_MODE) {
    const t = env.SLACK_APP_TOKEN ?? '';
    if (!t.startsWith('xapp-') && !t.startsWith('xoxe.xapp-')) {
      throw new Error(
        'SLACK_SOCKET_MODE=true の場合は SLACK_APP_TOKEN（xapp- または xoxe.xapp- で始まる App-Level Token）が必要です。Slack アプリの Basic Information → App-Level Tokens で発行してください。',
      );
    }
    if (t.startsWith('xoxe.xapp-')) {
      const missing = (['SLACK_APP_REFRESH_TOKEN', 'SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'] as const).filter((k) => !env[k]);
      if (missing.length > 0) {
        throw new Error(
          `SLACK_APP_TOKEN が xoxe.xapp- で始まる（12時間で失効し、自動更新が必要な）トークンです。次の設定も必要です: ${missing.join(', ')}（docs/slack-app-setup.md の「App-Level Token のローテーション」を参照）`,
        );
      }
      if (!env.SLACK_APP_REFRESH_TOKEN!.startsWith('xoxe-')) {
        throw new Error('SLACK_APP_REFRESH_TOKEN は xoxe-1- で始まる Refresh Token を設定してください。');
      }
    }
  }
  if (env.TRANSCRIBE_PROVIDER === 'openai' && !env.OPENAI_API_KEY) {
    throw new Error('TRANSCRIBE_PROVIDER=openai の場合は OPENAI_API_KEY が必要です（動画の音声の文字起こしに使います）。');
  }
  return {
    ...env,
    SLACK_TRIGGER_KEYWORDS:
      env.SLACK_TRIGGER_KEYWORDS.length > 0 ? env.SLACK_TRIGGER_KEYWORDS : ['薬事チェック'],
    maxFileSizeBytes: Math.floor(env.MAX_FILE_SIZE_MB * 1024 * 1024),
  };
}
