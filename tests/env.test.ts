import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';

const base = {
  SLACK_BOT_TOKEN: 'xoxb-1',
  SLACK_SIGNING_SECRET: 's',
  SLACK_SOCKET_MODE: 'false',
  OPENAI_API_KEY: 'sk',
  OPENAI_REVIEW_MODEL: 'model-x',
  SUPABASE_URL: 'https://x.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'k',
};

describe('loadEnv', () => {
  it('既定値を補い、カンマ区切りを配列にする', () => {
    const env = loadEnv({ ...base, OPENAI_VECTOR_STORE_IDS: 'vs_1, vs_2', SLACK_TRIGGER_KEYWORDS: '' });
    expect(env.OPENAI_VECTOR_STORE_IDS).toEqual(['vs_1', 'vs_2']);
    expect(env.SLACK_TRIGGER_KEYWORDS).toEqual(['薬事チェック']);
    expect(env.EXTERNAL_AI_SENDING_APPROVED).toBe(false);
    expect(env.maxFileSizeBytes).toBe(20 * 1024 * 1024);
  });
  it('外部AI送信の承認は明示的に true のときだけ有効', () => {
    expect(loadEnv({ ...base, EXTERNAL_AI_SENDING_APPROVED: 'TRUE' }).EXTERNAL_AI_SENDING_APPROVED).toBe(true);
    expect(loadEnv({ ...base, EXTERNAL_AI_SENDING_APPROVED: 'yes' }).EXTERNAL_AI_SENDING_APPROVED).toBe(false);
  });
  it('Socket Mode では App Token が必須', () => {
    expect(() => loadEnv({ ...base, SLACK_SOCKET_MODE: 'true' })).toThrow('SLACK_APP_TOKEN');
  });
  it('不足・不正な値はまとめて案内する', () => {
    expect(() => loadEnv({ ...base, SLACK_BOT_TOKEN: 'bad', SUPABASE_URL: 'nope' })).toThrow(/SLACK_BOT_TOKEN[\s\S]*SUPABASE_URL/);
  });
});
