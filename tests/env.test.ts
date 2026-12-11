import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';

const base = {
  SLACK_BOT_TOKEN: 'xoxb-1',
  SLACK_SIGNING_SECRET: 's',
  SLACK_SOCKET_MODE: 'false',
};

describe('loadEnv', () => {
  it('既定値を補い、カンマ区切りを配列にする', () => {
    const env = loadEnv({ ...base, SLACK_REVIEW_CHANNEL_IDS: 'C1, C2', SLACK_TRIGGER_KEYWORDS: '' });
    expect(env.SLACK_REVIEW_CHANNEL_IDS).toEqual(['C1', 'C2']);
    expect(env.SLACK_TRIGGER_KEYWORDS).toEqual(['薬事チェック']);
    expect(env.EXTERNAL_AI_SENDING_APPROVED).toBe(false);
    expect(env.maxFileSizeBytes).toBe(7 * 1024 * 1024);
    expect([env.CONFIG_DIR, env.KNOWLEDGE_DIR, env.DATA_DIR]).toEqual(['config', 'knowledge', 'data']);
  });
  it('Slack と Claude 以外の外部サービスの設定は不要', () => {
    expect(() => loadEnv(base)).not.toThrow();
  });
  it('Claude の既定モデルと effort high を補う。API キーは任意（未設定なら SDK の既定の認証を使う）', () => {
    const env = loadEnv(base);
    expect(env.CLAUDE_MODEL).toBe('claude-opus-5-5');
    expect(env.CLAUDE_EFFORT).toBe('high');
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(() => loadEnv({ ...base, CLAUDE_EFFORT: 'none' })).toThrow('CLAUDE_EFFORT');
  });
  it('画像サイズと枚数は Claude API の上限を超えて設定できない', () => {
    expect(() => loadEnv({ ...base, MAX_FILE_SIZE_MB: '20' })).toThrow('MAX_FILE_SIZE_MB');
    expect(() => loadEnv({ ...base, MAX_FILES_PER_REQUEST: '21' })).toThrow('MAX_FILES_PER_REQUEST');
  });
  it('外部AI送信の承認は明示的に true のときだけ有効', () => {
    expect(loadEnv({ ...base, EXTERNAL_AI_SENDING_APPROVED: 'TRUE' }).EXTERNAL_AI_SENDING_APPROVED).toBe(true);
    expect(loadEnv({ ...base, EXTERNAL_AI_SENDING_APPROVED: 'yes' }).EXTERNAL_AI_SENDING_APPROVED).toBe(false);
  });
  it('Socket Mode では App Token が必須', () => {
    expect(() => loadEnv({ ...base, SLACK_SOCKET_MODE: 'true' })).toThrow('SLACK_APP_TOKEN');
  });
  it('不足・不正な値はまとめて案内する', () => {
    expect(() => loadEnv({ ...base, SLACK_BOT_TOKEN: 'bad', PORT: 'x' })).toThrow(/SLACK_BOT_TOKEN[\s\S]*PORT/);
  });
  it('動画・LP は既定で有効、音声の文字起こしは既定で無効（外部への送信を増やさない）', () => {
    const env = loadEnv(base);
    expect(env).toMatchObject({ MAX_VIDEOS_PER_REQUEST: 2, MAX_LP_URLS: 2, LP_VIEWPORT: 'mobile', TRANSCRIBE_PROVIDER: 'none', TRANSCRIBE_MODEL: 'gpt-transcribe' });
  });
  it('文字起こしを openai にするなら OPENAI_API_KEY が必須', () => {
    expect(() => loadEnv({ ...base, TRANSCRIBE_PROVIDER: 'openai' })).toThrow('OPENAI_API_KEY');
    expect(loadEnv({ ...base, TRANSCRIBE_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-x' }).TRANSCRIBE_PROVIDER).toBe('openai');
    // Render の画面で空欄のまま作った場合（render.yaml で sync: false）
    expect(loadEnv({ ...base, TRANSCRIBE_PROVIDER: '', EXTERNAL_AI_SENDING_APPROVED: '' })).toMatchObject({ TRANSCRIBE_PROVIDER: 'none', EXTERNAL_AI_SENDING_APPROVED: false });
  });
  it('お知らせの投稿は既定で有効、明示的に false にしたときだけ止める', () => {
    expect(loadEnv(base).ANNOUNCE_UPDATES).toBe(true);
    expect(loadEnv({ ...base, ANNOUNCE_UPDATES: 'false' }).ANNOUNCE_UPDATES).toBe(false);
    expect(loadEnv({ ...base, ANNOUNCE_UPDATES: 'true' }).ANNOUNCE_UPDATES).toBe(true);
  });
});
