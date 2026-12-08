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

  OPENAI_API_KEY: z.string().min(1),
  OPENAI_REVIEW_MODEL: z.string().min(1),
  OPENAI_VECTOR_STORE_IDS: csv,
  OPENAI_REASONING_EFFORT: z.enum(['none', 'low', 'medium', 'high']).optional(),

  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_STORAGE_BUCKET: z.string().min(1).default('review-assets'),

  REVIEW_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  MAX_FILE_SIZE_MB: z.coerce.number().positive().default(20),
  MAX_FILES_PER_REQUEST: z.coerce.number().int().min(1).max(50).default(10),
  ASSET_RETENTION_DAYS: z.coerce.number().int().min(1).default(180),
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
