import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ClaudeLlmClient } from '../src/review/llm.js';
import { UserFacingError } from '../src/util/errors.js';

/** 実際に送られる HTTP リクエストを捕まえて、Claude API への送り方を確認する（外部には接続しない） */
async function capture(): Promise<{ url: string; headers: Headers; body: Record<string, any> }> {
  let captured: { url: string; headers: Headers; body: Record<string, any> } | undefined;
  const fetchMock = async (url: string | URL | Request, init?: RequestInit) => {
    captured = { url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) };
    return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'stop' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  };
  const llm = new ClaudeLlmClient('sk-ant-test', { fetch: fetchMock as typeof fetch, maxRetries: 0 });
  await expect(
    llm.structured({
      model: 'model-x',
      system: '共通指示',
      content: [
        { type: 'document', fileId: 'file_a', title: '資料A', context: '現行' },
        { type: 'document', fileId: 'file_b', title: '資料B', context: null },
        { type: 'image', mediaType: 'image/png', base64: 'AAAA' },
        { type: 'text', text: '依頼ごとの情報' },
      ],
      schema: z.object({ ok: z.boolean() }),
      schemaName: 'test_call',
      effort: 'high',
    }),
  ).rejects.toThrow();
  return captured!;
}

describe('ClaudeLlmClient のリクエスト', () => {
  it('モデル・effort・構造化出力・拒否時フォールバック・ストリーミングを指定する', async () => {
    const { url, headers, body } = await capture();
    expect(url).toContain('/v1/messages');
    expect(headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(body.model).toBe('model-x');
    expect(body.stream).toBe(true);
    expect(body.fallbacks).toBe('default');
    expect(body.output_config.effort).toBe('high');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body).not.toHaveProperty('thinking.budget_tokens');
  });

  it('system と最後の資料にキャッシュの区切りを置き、画像は base64、資料は file_id で送る', async () => {
    const { body } = await capture();
    expect(body.system).toEqual([{ type: 'text', text: '共通指示', cache_control: { type: 'ephemeral' } }]);
    const content = body.messages[0].content as Record<string, any>[];
    expect(content.map((c) => c.type)).toEqual(['document', 'document', 'image', 'text']);
    expect(content[0]).toMatchObject({ source: { type: 'file', file_id: 'file_a' }, title: '資料A', context: '現行' });
    expect(content[0]).not.toHaveProperty('cache_control');
    expect(content[1]).toMatchObject({ source: { type: 'file', file_id: 'file_b' }, cache_control: { type: 'ephemeral' } });
    expect(content[1]).not.toHaveProperty('context');
    expect(content[2]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
    expect(content[3]).toEqual({ type: 'text', text: '依頼ごとの情報' });
  });
});

function sse(text: string, stopReason: string, model = 'model-x', stopDetails: unknown = null): Response {
  const events: [string, unknown][] = [
    ['message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, stop_details: null, usage: { input_tokens: 100, output_tokens: 0, cache_read_input_tokens: 900, cache_creation_input_tokens: 50 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null, stop_details: stopDetails }, usage: { output_tokens: 20 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  const body = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const call = {
  model: 'model-x',
  system: 's',
  content: [{ type: 'text' as const, text: 't' }],
  schema: z.object({ ok: z.boolean() }),
  schemaName: 'test_call',
};
const client = (res: () => Response) => new ClaudeLlmClient('sk-ant-test', { fetch: (async () => res()) as typeof fetch, maxRetries: 0 });

describe('ClaudeLlmClient の応答処理', () => {
  it('構造化出力を解析し、キャッシュを含めたトークン数と応答モデルを返す', async () => {
    const res = await client(() => sse('{"ok":true}', 'end_turn')).structured(call);
    expect(res.parsed).toEqual({ ok: true });
    expect(res.usage).toEqual({ input: 1050, output: 20, total: 1070, cacheRead: 900, cacheWrite: 50 });
    expect(res.model).toBe('model-x');
  });

  it('拒否（refusal）は利用者に見せるエラーにする', async () => {
    const p = client(() => sse('', 'refusal', 'model-x', { type: 'refusal', category: 'bio', explanation: null })).structured(call);
    await expect(p).rejects.toThrow(/拒否.*bio/);
    await expect(p).rejects.toBeInstanceOf(UserFacingError);
  });

  it('スキーマに合わない応答はエラーにする', async () => {
    await expect(client(() => sse('{"ok":"yes"}', 'end_turn')).structured(call)).rejects.toThrow('解析できません');
  });

  it('上限で途中終了した応答は使わない', async () => {
    const p = client(() => sse('{"ok":', 'max_tokens')).structured(call);
    await expect(p).rejects.toThrow('途中で終了');
    await expect(p).rejects.toBeInstanceOf(UserFacingError);
  });
});
