import { describe, expect, it } from 'vitest';
import { zodTextFormat } from 'openai/helpers/zod';
import { CheckerOutputSchema, IntegratedResultSchema, MaterialSchema } from '../src/review/schema.js';

/** OpenAI Structured Outputs (strict) に変換できること、全プロパティが required であることを確認 */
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
])('%s schema', (name, schema) => {
  it('strict な JSON Schema に変換でき、全オブジェクトで required = 全プロパティ / additionalProperties=false', () => {
    const fmt = zodTextFormat(schema, name);
    expect(fmt.type).toBe('json_schema');
    expect(fmt.strict).toBe(true);
    walk(fmt.schema, (o) => {
      if (o.type === 'object' && o.properties) {
        expect(o.additionalProperties).toBe(false);
        expect([...(o.required as string[])].sort()).toEqual(Object.keys(o.properties as object).sort());
      }
    });
  });
});
