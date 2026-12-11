import { describe, expect, it } from 'vitest';
import { applyGuardrails, computeOverallRisk, type GuardrailContext } from '../src/review/guardrails.js';
import { normalize, findKeywordHits } from '../src/review/precheck.js';
import type { RuleConfig } from '../src/knowledge/clientConfig.js';
import { reviewFinding, reviewResult } from './helpers/fixtures.js';

const ctx = (o: Partial<GuardrailContext> = {}): GuardrailContext => ({
  categoryKnown: true,
  previousFindingCount: 0,
  rules: [],
  copyText: null,
  ...o,
});

const rule = (o: Partial<RuleConfig> = {}): RuleConfig => ({
  title: '最上級表現の禁止',
  body: '根拠なく最上級表現を使わない',
  type: 'prohibited_expression',
  keywords: ['No.1', '最安値'],
  severity: 'high',
  media: null,
  ...o,
});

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
      reviewResult({ overall_risk: 'caution', findings: [reviewFinding({ risk: 'caution' })], requires_human_review: false }),
      ctx({ categoryKnown: false }),
    );
    expect(r.overall_risk).toBe('pending');
    expect(r.missing_info[0]).toContain('商材区分');
    expect(r.requires_human_review).toBe(true);
  });

  it('商材区分が不明でも high は high のまま', () => {
    expect(applyGuardrails(reviewResult(), ctx({ categoryKnown: false })).overall_risk).toBe('high');
  });

  it('AI が low と言っても high の指摘があれば総合は high', () => {
    expect(applyGuardrails(reviewResult({ overall_risk: 'low' }), ctx()).overall_risk).toBe('high');
  });

  it('一般知識だけを根拠にした法的指摘には、その旨を明記し人の確認を必須にする', () => {
    const r = applyGuardrails(
      reviewResult({
        overall_risk: 'caution',
        findings: [
          reviewFinding({
            risk: 'caution',
            requires_human_review: false,
            human_reviewer_roles: [],
            basis: [{ source: '景品表示法', citation: null, layer: 'general_knowledge' }],
          }),
        ],
        requires_human_review: false,
      }),
      ctx(),
    );
    const f = r.findings[0]!;
    expect(f.reason).toContain('登録ナレッジでの裏付けなし');
    expect(f.requires_human_review).toBe(true);
    expect(f.human_reviewer_roles.length).toBeGreaterThan(0);
    expect(r.requires_human_review).toBe(true);
  });

  it('指摘を重い順（high → pending → caution → low）に並べる', () => {
    const r = applyGuardrails(
      reviewResult({
        findings: [
          reviewFinding({ risk: 'low', location: 'L' }),
          reviewFinding({ risk: 'caution', location: 'C' }),
          reviewFinding({ risk: 'high', location: 'H' }),
          reviewFinding({ risk: 'pending', location: 'P' }),
        ],
      }),
      ctx(),
    );
    expect(r.findings.map((f) => f.location)).toEqual(['H', 'P', 'C', 'L']);
  });

  it('禁止表現のキーワードを AI が見落としたら、キーワード一致の指摘を追加する（画像内文字も対象）', () => {
    const r = applyGuardrails(
      reviewResult({
        image_texts: [{ location: '画像1 中央', text: '満足度ＮＯ．１', prominence: 'large' }],
        findings: [],
        overall_risk: 'low',
        requires_human_review: false,
      }),
      ctx({ rules: [rule(), rule({ type: 'required_annotation', title: '注釈', keywords: ['個人の感想'] })], copyText: '業界最安値' }),
    );
    expect(r.findings.map((f) => f.quoted_text).sort()).toEqual(['満足度ＮＯ．１', '業界最安値'].sort());
    expect(r.findings.every((f) => f.issue_type === 'client_rule' && f.basis[0]!.layer === 'client_rule')).toBe(true);
    expect(r.overall_risk).toBe('high');
  });

  it('AI がすでに指摘しているキーワードは重複して追加しない', () => {
    const r = applyGuardrails(
      reviewResult({ image_texts: [], findings: [reviewFinding({ quoted_text: '業界最安値', issue_type: 'client_rule' })] }),
      ctx({ rules: [rule()], copyText: '業界最安値' }),
    );
    expect(r.findings).toHaveLength(1);
  });

  it('存在しない前回指摘番号は新規扱いにし、解消状況からも除く', () => {
    const r = applyGuardrails(
      reviewResult({
        findings: [reviewFinding({ previous_ref: '#5', resolution_status: 'unresolved' }), reviewFinding({ previous_ref: '2', resolution_status: 'unresolved' })],
        previous_findings_status: [
          { ref: '#1', status: 'resolved', note: '' },
          { ref: '#9', status: 'resolved', note: '' },
        ],
      }),
      ctx({ previousFindingCount: 2 }),
    );
    expect(r.findings.map((f) => [f.previous_ref, f.resolution_status])).toEqual([
      [null, 'new'],
      ['#2', 'unresolved'],
    ]);
    expect(r.previous_findings_status.map((p) => p.ref)).toEqual(['#1']);
  });
});

describe('findKeywordHits / normalize', () => {
  it('全角・半角や大文字小文字の揺れを吸収する', () => {
    expect(normalize('ＮＯ．１ ｶﾞｲﾄﾞ')).toBe(normalize('no.1ガイド'));
    expect(findKeywordHits([rule()], [{ where: '本文コピー', text: 'ＮＯ．１獲得' }])).toHaveLength(1);
  });
});

describe('対応の分担（handling）', () => {
  const run = (o: Parameters<typeof reviewFinding>[0]) =>
    applyGuardrails(reviewResult({ findings: [reviewFinding(o)], overall_risk: 'caution' }), ctx()).findings[0]!;

  it('リスク高は、AI がクライアント判断や参考にしていても「修正を推奨」にする', () => {
    expect(run({ risk: 'high', handling: 'client_decision', client_decision_point: '残すか' }).handling).toBe('revise');
    expect(run({ risk: 'high', handling: 'reference' }).handling).toBe('revise');
  });

  it('リスク中は AI の判断（クライアント判断／修正推奨）をそのまま使う', () => {
    expect(run({ risk: 'caution', handling: 'client_decision', client_decision_point: '調査概要を示せるか' })).toMatchObject({
      handling: 'client_decision',
      client_decision_point: '調査概要を示せるか',
    });
    expect(run({ risk: 'caution', handling: 'revise' }).handling).toBe('revise');
  });

  it('判定保留を参考扱いにしない（不足情報をクライアントに確認する）', () => {
    const f = run({ risk: 'pending', handling: 'reference', missing_info: ['調査の出典'] });
    expect(f.handling).toBe('client_decision');
    expect(f.client_decision_point).toContain('調査の出典');
  });

  it('クライアント判断なのに判断してほしいことが空なら、定型文で補う', () => {
    expect(run({ risk: 'caution', handling: 'client_decision', client_decision_point: ' ' }).client_decision_point).toContain('ご判断ください');
  });

  it('禁止キーワードの自動検出は、ルールの重さに応じて修正推奨かクライアント判断にする', () => {
    const add = (severity: RuleConfig['severity']) =>
      applyGuardrails(reviewResult({ findings: [], overall_risk: 'low' }), ctx({ rules: [rule({ severity })], copyText: '業界最安値' })).findings[0]!;
    expect(add('high').handling).toBe('revise');
    expect(add('caution')).toMatchObject({ handling: 'client_decision', risk: 'caution' });
    expect(add('caution').client_decision_point).toContain('最安値');
  });
});

describe('言い換え案・全体リライト案の禁止キーワード', () => {
  it('言い換え案に禁止キーワードがあれば、条件に明記し、対応後のリスクをルールの重さまで上げる', () => {
    const r = applyGuardrails(
      reviewResult({
        findings: [
          reviewFinding({
            rewrites: [
              { style: 'safe', text: '毎日のケアに', risk_after: 'low', note: null },
              { style: 'bold', text: '業界最安値のケア', risk_after: 'low', note: '価格調査がある場合' },
            ],
          }),
        ],
        overall_rewrite: '業界最安値のケア\n※個人の感想です',
      }),
      ctx({ rules: [rule()] }),
    );
    const [safe, bold] = r.findings[0]!.rewrites;
    expect(safe).toMatchObject({ risk_after: 'low', note: null });
    expect(bold!.risk_after).toBe('high');
    expect(bold!.note).toContain('価格調査がある場合／クライアントの禁止キーワード「最安値」を含みます');
    expect(r.overall_rewrite).toContain('【注意】クライアントの禁止キーワード「最安値」が残っています');
  });

  it('禁止キーワードがなければ変えない', () => {
    const r = applyGuardrails(reviewResult(), ctx({ rules: [rule()] }));
    expect(r.overall_rewrite).toBe(reviewResult().overall_rewrite);
    expect(r.findings[0]!.rewrites).toEqual(reviewFinding().rewrites);
  });
});

