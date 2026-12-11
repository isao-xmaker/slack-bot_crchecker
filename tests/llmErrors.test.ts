import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { describeApiError } from '../src/review/llm.js';
import { UserFacingError } from '../src/util/errors.js';

const apiError = (status: number) => new Anthropic.APIError(status, { type: 'error', error: { type: 'x', message: 'detail-body' } }, undefined, new Headers());

describe('describeApiError', () => {
  it('Claude API のエラーを、利用者に見せてよい説明に変え、詳細はログ用に残す', () => {
    const cases: [number, string][] = [
      [401, 'ANTHROPIC_API_KEY'],
      [402, 'Billing'],
      [429, '利用上限'],
      [413, '大きすぎて'],
      [529, '混み合って'],
      [500, '混み合って'],
      [400, '（400）'],
    ];
    for (const [status, text] of cases) {
      const e = describeApiError(apiError(status));
      expect(e).toBeInstanceOf(UserFacingError);
      expect(e.message).toContain(text);
      expect((e as UserFacingError).detail).toContain(String(status));
    }
  });

  it('接続エラーは「接続できませんでした」、API 以外のエラーはそのまま', () => {
    expect(describeApiError(new Anthropic.APIConnectionError({ message: 'socket hang up' })).message).toContain('接続できませんでした');
    const plain = new TypeError('boom');
    expect(describeApiError(plain)).toBe(plain);
  });
});
