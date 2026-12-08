import type { CheckerOutput, Finding, IntegratedFinding, IntegratedResult, Material } from '../../src/review/schema.js';
import type { ContentPart, LlmCall, LlmClient, LlmResult } from '../../src/review/llm.js';
import type { z } from 'zod';
import pino from 'pino';

export const silentLogger = pino({ level: 'silent' });

export function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    scope: 'expression',
    location: '画像1 上部メインコピー',
    quoted_text: 'シミが消える',
    issue_type: 'legal',
    legal_or_operational: 'legal',
    risk: 'high',
    reason: '医薬部外品の承認効能を超える表現',
    consumer_impression: 'シミが完全に消えると受け取られる',
    basis: [{ source: '医薬品等適正広告基準', citation: null, layer: 'law_guideline' }],
    missing_info: [],
    suggestions: ['メラニンの生成を抑え、シミ・そばかすを防ぐ'],
    requires_human_review: true,
    human_reviewer_roles: ['薬事'],
    ...overrides,
  };
}

export function integratedFinding(overrides: Partial<IntegratedFinding> = {}): IntegratedFinding {
  return { ...finding(), checkers: ['expression', 'legal'], previous_ref: null, resolution_status: 'new', ...overrides };
}

export function integrated(overrides: Partial<IntegratedResult> = {}): IntegratedResult {
  return {
    overall_risk: 'high',
    summary: '承認効能を超える表現があります。',
    overall_impression: 'シミが消える化粧品という印象',
    findings: [integratedFinding()],
    previous_findings_status: [],
    revision_summary: null,
    missing_info: [],
    requires_human_review: true,
    ...overrides,
  };
}

export const material: Material = {
  assets: [
    {
      label: '画像1: banner.png',
      texts: [
        { position: '上部', role: 'headline', text: 'シミが消える！', prominence: 'large' },
        { position: '右下', role: 'annotation', text: '※個人の感想です', prominence: 'tiny' },
      ],
      visual_elements: ['女性の顔のアップ', 'ビフォーアフター風の左右比較'],
      overall_description: '美容液のバナー',
    },
  ],
  ad_copy_summary: 'シミが消える美容液',
  inferred_main_claims: ['シミが消える'],
};

export const checkerOutput: CheckerOutput = { observations: '所見', findings: [finding()], missing_info: [] };

/** スキーマ名ごとに応答を返すモック LLM。呼び出し内容を記録する */
export class MockLlm implements LlmClient {
  calls: LlmCall<z.ZodType>[] = [];
  constructor(
    private readonly responses: Record<string, unknown | ((call: LlmCall<z.ZodType>) => unknown)>,
    /** 呼び出し名ごとに応答モデルを差し替える（フォールバックの再現用） */
    private readonly models: Record<string, string> = {},
  ) {}

  private servedModel(name: string): string {
    return this.models[name] ?? 'model-x';
  }

  async structured<S extends z.ZodType>(call: LlmCall<S>): Promise<LlmResult<z.infer<S>>> {
    this.calls.push(call as unknown as LlmCall<z.ZodType>);
    const r = this.responses[call.schemaName];
    if (r === undefined) throw new Error(`no mock for ${call.schemaName}`);
    const value = typeof r === 'function' ? (r as (c: LlmCall<z.ZodType>) => unknown)(call as unknown as LlmCall<z.ZodType>) : r;
    if (value instanceof Error) throw value;
    // スキーマに合致するかも検証する（モックの取り違え防止）
    const parsed = call.schema.parse(value) as z.infer<S>;
    return { parsed, usage: { input: 10, output: 5, total: 15, cacheRead: 0, cacheWrite: 0 }, model: this.servedModel(call.schemaName) };
  }
}

export function hasImage(content: ContentPart[]): boolean {
  return content.some((c) => c.type === 'image');
}

export function documentIds(content: ContentPart[]): string[] {
  return content.flatMap((c) => (c.type === 'document' ? [c.fileId] : []));
}
