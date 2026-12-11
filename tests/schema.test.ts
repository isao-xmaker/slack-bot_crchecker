import { describe, expect, it } from 'vitest';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { ReviewOutputSchema, ReviewResultSchema, fromReviewOutput, toReviewOutput } from '../src/review/schema.js';
import { reviewResult } from './helpers/fixtures.js';

/** Claude の構造化出力（output_config.format）に変換でき、出力の形が一定になることを確認 */
function walk(node: unknown, visit: (o: Record<string, unknown>) => void) {
  if (Array.isArray(node)) node.forEach((n) => walk(n, visit));
  else if (node && typeof node === 'object') {
    visit(node as Record<string, unknown>);
    Object.values(node).forEach((n) => walk(n, visit));
  }
}

describe('ReviewOutputSchema（AI に送るスキーマ）', () => {
  it('JSON Schema に変換でき、全オブジェクトで required = 全プロパティ / additionalProperties=false', () => {
    const fmt = betaZodOutputFormat(ReviewOutputSchema);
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

  it('anyOf（nullable など）を含まない（Claude API の「compiled grammar is too large」を避けるため）', () => {
    const json = JSON.stringify(betaZodOutputFormat(ReviewOutputSchema).schema);
    expect(json).not.toContain('anyOf');
    expect(json).not.toContain('"null"');
  });

  it('空文字は null に、null は空文字に変換され、往復で元に戻る', () => {
    const r = reviewResult();
    const out = toReviewOutput(r);
    expect(() => ReviewOutputSchema.parse(out)).not.toThrow();
    expect(fromReviewOutput(out)).toEqual(r);

    const blank = { ...out, revision_summary: '  ', findings: out.findings.map((f) => ({ ...f, if_kept: '', previous_ref: '' })) };
    const back = fromReviewOutput(blank);
    expect(back.revision_summary).toBeNull();
    expect(back.findings[0]!.if_kept).toBeNull();
    expect(back.findings[0]!.previous_ref).toBeNull();
  });

  it('画像内文字の書き起こしを判断より先に出力させる（項目の順序）', () => {
    const keys = Object.keys(ReviewOutputSchema.shape);
    expect(keys.indexOf('image_texts')).toBeLessThan(keys.indexOf('findings'));
    expect(keys.indexOf('findings')).toBeLessThan(keys.indexOf('overall_risk'));
  });

  it('プログラム内の形とキーが同じ', () => {
    expect(Object.keys(ReviewOutputSchema.shape)).toEqual(Object.keys(ReviewResultSchema.shape));
  });

  it('テスト用の応答がスキーマに合う', () => {
    expect(() => ReviewResultSchema.parse(reviewResult())).not.toThrow();
  });
});
