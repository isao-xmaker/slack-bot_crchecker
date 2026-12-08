import { describe, expect, it } from 'vitest';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { CheckerOutputSchema, IntegratedResultSchema, MaterialSchema } from '../src/review/schema.js';

/** Claude の構造化出力（output_config.format）に変換でき、出力の形が一定になることを確認 */
function walk(node: unknown, visit: (o: Record<string, unknown>) => void) {
  if (Array.isArray(node)) node.forEach((n) => walk(n, visit));
  else if (node && typeof node === 'object') {
    visit(node as Record<string, unknown>);
    Object.values(node).forEach((n) => walk(n, visit));
  }
}

describe.each([
  ['material_transcription', MaterialSchema],
  ['checker', CheckerOutputSchema],
  ['integrated_review', IntegratedResultSchema],
])('%s schema', (_name, schema) => {
  it('JSON Schema に変換でき、全オブジェクトで required = 全プロパティ / additionalProperties=false', () => {
    const fmt = betaZodOutputFormat(schema);
    expect(fmt.type).toBe('json_schema');
    let objects = 0;
    walk(fmt.schema, (o) => {
      if (o.type === 'object' && o.properties) {
        objects += 1;
        expect(o.additionalProperties).toBe(false);
        expect([...(o.required as string[])].sort()).toEqual(Object.keys(o.properties as object).sort());
      }
    });
    expect(objects).toBeGreaterThan(0);
  });

  it('変換後のスキーマで応答を解析できる', () => {
    const fmt = betaZodOutputFormat(schema);
    expect(typeof fmt.parse).toBe('function');
  });
});
