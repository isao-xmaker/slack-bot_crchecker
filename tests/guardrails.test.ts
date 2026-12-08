import { describe, expect, it } from 'vitest';
import { applyGuardrails, computeOverallRisk } from '../src/review/guardrails.js';
import { integrated, integratedFinding } from './helpers/fixtures.js';

describe('computeOverallRisk', () => {
  it('high が1つでもあれば high', () => {
    expect(computeOverallRisk(['low', 'high', 'pending'], 'low')).toBe('high');
  });
  it('high がなく pending があれば判定保留', () => {
    expect(computeOverallRisk(['caution', 'pending'], 'caution')).toBe('pending');
  });
  it('AI の総合判定より指摘の最大値を優先して慎重側に倒す', () => {
    expect(computeOverallRisk(['caution'], 'low')).toBe('caution');
  });
  it('指摘なしなら AI の判定（なければ low）', () => {
    expect(computeOverallRisk([], 'low')).toBe('low');
    expect(computeOverallRisk([], 'caution')).toBe('caution');
  });
});

describe('applyGuardrails', () => {
  it('商材区分が不明なら、high 以外は判定保留にし不足情報に商材区分を加える', () => {
    const r = applyGuardrails(
      integrated({ overall_risk: 'caution', findings: [integratedFinding({ risk: 'caution' })], requires_human_review: false }),
      { categoryKnown: false },
    );
    expect(r.overall_risk).toBe('pending');
    expect(r.missing_info[0]).toContain('商材区分');
    expect(r.requires_human_review).toBe(true);
  });

  it('商材区分が不明でも high は high のまま', () => {
    const r = applyGuardrails(integrated(), { categoryKnown: false });
    expect(r.overall_risk).toBe('high');
  });

  it('一般知識だけを根拠にした法的指摘には、その旨を明記し人の確認を必須にする', () => {
    const r = applyGuardrails(
      integrated({
        overall_risk: 'caution',
        findings: [
          integratedFinding({
            risk: 'caution',
            requires_human_review: false,
            human_reviewer_roles: [],
            basis: [{ source: '景品表示法', citation: null, layer: 'general_knowledge' }],
          }),
        ],
        requires_human_review: false,
      }),
      { categoryKnown: true },
    );
    const f = r.findings[0]!;
    expect(f.reason).toContain('登録ナレッジでの裏付けなし');
    expect(f.requires_human_review).toBe(true);
    expect(f.human_reviewer_roles.length).toBeGreaterThan(0);
    expect(r.requires_human_review).toBe(true);
  });

  it('指摘を重い順（high → pending → caution → low）に並べる', () => {
    const r = applyGuardrails(
      integrated({
        findings: [
          integratedFinding({ risk: 'low', location: 'L' }),
          integratedFinding({ risk: 'caution', location: 'C' }),
          integratedFinding({ risk: 'high', location: 'H' }),
          integratedFinding({ risk: 'pending', location: 'P' }),
        ],
      }),
      { categoryKnown: true },
    );
    expect(r.findings.map((f) => f.location)).toEqual(['H', 'P', 'C', 'L']);
  });
});
