import { describe, expect, it } from 'vitest';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { ReviewResultSchema } from '../src/review/schema.js';
import { reviewResult } from './helpers/fixtures.js';

/** Claude の構造化出力（output_config.format）に変換でき、出力の形が一定になることを確認 */
function walk(node: unknown, visit: (o: Record<string, unknown>) => void) {
  if (Array.isArray(node)) node.forEach((n) => walk(n, visit));
  else if (node && typeof node === 'object') {
    visit(node as Record<string, unknown>);
    Object.values(node).forEach((n) => walk(n, visit));
  }
}

describe('ReviewResultSchema', () => {
  it('JSON Schema に変換でき、全オブジェクトで required = 全プロパティ / additionalProperties=false', () => {
    const fmt = betaZodOutputFormat(ReviewResultSchema);
    expect(fmt.type).toBe('json_schema');
    let objects = 0;
    walk(fmt.schema, (o) => {
      if (o.type === 'object' && o.properties) {
        objects += 1;
        expect(o.additionalProperties).toBe(false);
        expect([...(o.required as string[])].sort()).toEqual(Object.keys(o.properties as object).sort());
      }
    });
    expect(objects).toBeGreaterThan(3);
  });

  it('画像内文字の書き起こしを判断より先に出力させる（項目の順序）', () => {
    const keys = Object.keys(ReviewResultSchema.shape);
    expect(keys.indexOf('image_texts')).toBeLessThan(keys.indexOf('findings'));
    expect(keys.indexOf('findings')).toBeLessThan(keys.indexOf('overall_risk'));
  });

  it('テスト用の応答がスキーマに合う', () => {
    expect(() => ReviewResultSchema.parse(reviewResult())).not.toThrow();
  });
});
