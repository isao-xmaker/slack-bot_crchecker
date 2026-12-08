import { describe, expect, it } from 'vitest';
import { buildResultMessages } from '../src/slack/blocks/result.js';
import type { ReviewFindingRow, ReviewRequestRow } from '../src/db/types.js';
import type { EngineOutput } from '../src/review/engine.js';
import { integrated } from './helpers/fixtures.js';

const req = (over: Partial<ReviewRequestRow> = {}) =>
  ({ id: '11111111-2222-3333-4444-555555555555', parent_request_id: null, revision_no: 1, ...over }) as ReviewRequestRow;

const row = (seq: number, over: Partial<ReviewFindingRow> = {}): ReviewFindingRow => ({
  id: `aaaaaaaa-bbbb-cccc-dddd-${String(seq).padStart(12, '0')}`,
  result_id: 'r',
  request_id: 'q',
  seq,
  risk: 'caution',
  scope: 'expression',
  issue_type: 'misleading',
  legal_or_operational: 'legal',
  checkers: ['expression'],
  location: `箇所${seq}`,
  quoted_text: 'x'.repeat(4000),
  reason: 'y'.repeat(4000),
  consumer_impression: 'z',
  basis: [{ source: '景表法', citation: '第5条', layer: 'general_knowledge' }],
  missing_info: ['調査概要'],
  suggestions: ['案1', '案2'],
  requires_human_review: true,
  human_reviewer_roles: ['法務'],
  previous_finding_id: null,
  resolution_status: 'new',
  ...over,
});

const out = (over: Partial<EngineOutput['result']> = {}): EngineOutput => ({
  result: integrated(over),
  material: null,
  checkerOutputs: {},
  previousRefMap: {},
  knowledgeRefs: [],
  usage: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 },
  model: 'model-x',
  promptVersion: 'v1',
  durationMs: 12_000,
});

describe('buildResultMessages', () => {
  it('Block Kit の上限（50ブロック/メッセージ、3000文字/テキスト、overflow値150文字）を守る', () => {
    const findings = Array.from({ length: 30 }, (_, i) => row(i + 1));
    const msgs = buildResultMessages(req(), out(), findings);
    expect(msgs.length).toBe(1 + Math.ceil(30 / 12));
    for (const m of msgs) {
      expect(m.blocks.length).toBeLessThanOrEqual(50);
      const json = JSON.stringify(m.blocks);
      for (const t of json.matchAll(/"text":"((?:[^"\\]|\\.)*)"/g)) expect(t[1]!.length).toBeLessThanOrEqual(3000);
      for (const v of json.matchAll(/"value":"((?:[^"\\]|\\.)*)"/g)) expect(v[1]!.length).toBeLessThanOrEqual(150);
    }
  });

  it('総合リスク・免責・人による確認・不足情報を表示する', () => {
    const [head] = buildResultMessages(req(), out({ overall_risk: 'pending', missing_info: ['商材区分'] }), [row(1)]);
    const json = JSON.stringify(head);
    expect(json).toContain('判定保留');
    expect(json).toContain('適法性を保証するものではありません');
    expect(json).toContain('人による確認');
    expect(json).toContain('商材区分');
  });

  it('再審査では前回指摘の解消状況と、指摘ごとの解消区分を表示する', () => {
    const msgs = buildResultMessages(
      req({ parent_request_id: 'p', revision_no: 2 }),
      out({ previous_findings_status: [{ ref: 'P1', status: 'resolved', note: '削除された' }], revision_summary: '改善' }),
      [row(1, { resolution_status: 'unresolved' })],
    );
    const json = JSON.stringify(msgs);
    expect(json).toContain('再審査 第2版');
    expect(json).toContain('前回指摘の解消状況');
    expect(json).toContain('✅ 解消');
    expect(json).toContain('↩️ 未解消');
  });

  it('AI出力に含まれる Slack の制御文字はエスケープする', () => {
    const msgs = buildResultMessages(req(), out({ summary: '<!channel> 注意' }), []);
    expect(JSON.stringify(msgs)).not.toContain('<!channel>');
  });
});
