import { cpSync, mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { z } from 'zod';
import type { ContentPart, LlmCall, LlmClient, LlmResult } from '../../src/review/llm.js';
import { toReviewOutput, type Finding, type ReviewFinding, type ReviewResult } from '../../src/review/schema.js';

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
    rewrites: [
      { style: 'safe', text: 'メラニンの生成を抑え、シミ・そばかすを防ぐ', risk_after: 'low', note: null },
      { style: 'bold', text: '紫外線によるシミ・そばかすを防ぐ', risk_after: 'low', note: '医薬部外品の承認効能の範囲内であること' },
    ],
    suggestions: [],
    handling: 'revise',
    client_decision_point: null,
    if_kept: null,
    requires_human_review: true,
    human_reviewer_roles: ['薬事'],
    ...overrides,
  };
}

export function reviewFinding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return { ...finding(), previous_ref: null, resolution_status: 'new', ...overrides };
}

export function reviewResult(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    image_texts: [
      { location: '画像1 上部', text: 'シミが消える！', prominence: 'large' },
      { location: '画像1 右下', text: '※個人の感想です', prominence: 'tiny' },
    ],
    overall_impression: 'シミが消える化粧品という印象',
    findings: [reviewFinding()],
    overall_risk: 'high',
    overall_rewrite: 'メラニンの生成を抑え、シミ・そばかすを防ぐ\n※個人の感想です',
    summary: '承認効能を超える表現があります。',
    previous_findings_status: [],
    revision_summary: null,
    missing_info: [],
    requires_human_review: true,
    ...overrides,
  };
}

/** スキーマ名ごとに応答を返すモック LLM。呼び出し内容を記録する */
export class MockLlm implements LlmClient {
  calls: LlmCall<z.ZodType>[] = [];
  constructor(private readonly responses: Record<string, unknown | ((call: LlmCall<z.ZodType>) => unknown)>) {}

  async structured<S extends z.ZodType>(call: LlmCall<S>): Promise<LlmResult<z.infer<S>>> {
    this.calls.push(call as unknown as LlmCall<z.ZodType>);
    const r = this.responses[call.schemaName];
    if (r === undefined) throw new Error(`no mock for ${call.schemaName}`);
    const value = typeof r === 'function' ? (r as (c: LlmCall<z.ZodType>) => unknown)(call as unknown as LlmCall<z.ZodType>) : r;
    if (value instanceof Error) throw value;
    // スキーマに合致するかも検証する（モックの取り違え防止）
    // 審査の応答は、テストではプログラム内の形（null あり）で書き、AI が返す形（空文字）に直して渡す
    const raw = call.schemaName === 'review' && value && typeof value === 'object' ? toReviewOutput(value as ReviewResult) : value;
    const parsed = call.schema.parse(raw) as z.infer<S>;
    return { parsed, usage: { input: 10, output: 5, total: 15, cacheRead: 0, cacheWrite: 0 }, model: 'model-x' };
  }
}

export function textOf(content: ContentPart[]): string {
  return content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
}

/**
 * リポジトリの config/*.example.yml を一時ディレクトリにコピーし、実ファイル名（channels.yml 等）にして返す。
 * 設定例がそのまま読み込めることの確認と、テスト用の設定を兼ねる。
 */
export function exampleConfigDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crcheck-config-'));
  cpSync('config', dir, { recursive: true });
  renameSync(join(dir, 'channels.example.yml'), join(dir, 'channels.yml'));
  renameSync(join(dir, 'clients', 'sample.example.yml'), join(dir, 'clients', 'sample.yml'));
  return dir;
}

export const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);
