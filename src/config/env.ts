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
  // Claude API の画像上限は 1枚 base64 で 10MB（元データで約 7.5MB）
  MAX_FILE_SIZE_MB: z.coerce.number().positive().max(7.5).default(7),
  // 1リクエストの画像が 20 枚を超えると解像度の上限が厳しくなるため 20 枚まで
  MAX_FILES_PER_REQUEST: z.coerce.number().int().min(1).max(20).default(10),
  EXTERNAL_AI_SENDING_APPROVED: bool,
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
  if (env.SLACK_SOCKET_MODE && !env.SLACK_APP_TOKEN?.startsWith('xapp-')) {
    throw new Error('SLACK_SOCKET_MODE=true の場合は SLACK_APP_TOKEN (xapp-...) が必要です。');
  }
  return {
    ...env,
    SLACK_TRIGGER_KEYWORDS:
      env.SLACK_TRIGGER_KEYWORDS.length > 0 ? env.SLACK_TRIGGER_KEYWORDS : ['薬事チェック'],
    maxFileSizeBytes: Math.floor(env.MAX_FILE_SIZE_MB * 1024 * 1024),
  };
}
