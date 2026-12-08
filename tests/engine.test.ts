import { describe, expect, it } from 'vitest';
import { ReviewEngine } from '../src/review/engine.js';
import type { ReviewInput } from '../src/review/types.js';
import type { ReviewFindingRow } from '../src/db/types.js';
import { checkerOutput, documentIds, hasImage, integrated, integratedFinding, material, MockLlm } from './helpers/fixtures.js';
import { REVIEW_SYSTEM } from '../src/review/prompts/checkers.js';

const baseInput = (over: Partial<ReviewInput> = {}): ReviewInput => ({
  requestId: 'req1',
  media: 'Meta',
  targets: ['banner', 'copy'],
  copyText: 'シミが消える美容液',
  extraContext: null,
  images: [{ assetId: 'a1', label: '画像1: banner.png', mimeType: 'image/png', base64: 'AAAA' }],
  knowledge: {
    category: { code: 'cosmetics', name: '化粧品', description: null, applicable_rules: [], is_active: true },
    client: null,
    product: null,
    evidence: [],
    clientRules: [],
    cases: [],
    lawDocuments: [
      { id: 'kd1', fileId: 'file_1', title: '医薬品等適正広告基準', issuer: '厚生労働省', docType: 'guideline', effectiveFrom: '2017-09-29', sourceUrl: null },
    ],
  },
  previousFindings: [],
  ...over,
});

const responses = {
  material_transcription: material,
  legal_checker: checkerOutput,
  expression_checker: checkerOutput,
  visual_checker: checkerOutput,
  context_checker: checkerOutput,
  evidence_checker: checkerOutput,
  integrated_review: integrated(),
};

const engine = (llm: MockLlm) => new ReviewEngine(llm, { reviewModel: 'model-x' });

describe('ReviewEngine', () => {
  it('書き起こし → 5チェッカー → 統合 の順に呼び出す', async () => {
    const llm = new MockLlm(responses);
    const stages: string[] = [];
    const out = await engine(llm).run(baseInput(), (s) => void stages.push(s));

    const names = llm.calls.map((c) => c.schemaName);
    expect(names[0]).toBe('material_transcription');
    expect(names.slice(1, 6).sort()).toEqual(
      ['context_checker', 'evidence_checker', 'expression_checker', 'legal_checker', 'visual_checker'].sort(),
    );
    expect(names[6]).toBe('integrated_review');
    expect(stages).toHaveLength(3);
    expect(out.result.overall_risk).toBe('high');
    expect(out.usage.total).toBe(15 * 7);
    expect(out.model).toBe('model-x');
    expect(out.knowledgeRefs).toEqual([{ documentId: 'kd1', fileId: 'file_1', title: '医薬品等適正広告基準' }]);
  });

  it('画像は書き起こし・ビジュアル・文脈チェッカーにだけ渡し、法令資料は法令・エビデンスだけに添付する', async () => {
    const llm = new MockLlm(responses);
    await engine(llm).run(baseInput());
    const by = (n: string) => llm.calls.find((c) => c.schemaName === n)!;
    expect(hasImage(by('material_transcription').content)).toBe(true);
    expect(hasImage(by('visual_checker').content)).toBe(true);
    expect(hasImage(by('context_checker').content)).toBe(true);
    expect(hasImage(by('legal_checker').content)).toBe(false);
    expect(hasImage(by('expression_checker').content)).toBe(false);
    expect(documentIds(by('legal_checker').content)).toEqual(['file_1']);
    expect(documentIds(by('evidence_checker').content)).toEqual(['file_1']);
    expect(documentIds(by('visual_checker').content)).toEqual([]);
    expect(documentIds(by('integrated_review').content)).toEqual([]);
    // 資料はキャッシュを効かせるため先頭に置く
    expect(by('legal_checker').content[0]!.type).toBe('document');
  });

  it('5チェッカーは同じ system を使い（キャッシュ共有）、担当観点はユーザーメッセージ側で渡す', async () => {
    const llm = new MockLlm(responses);
    await engine(llm).run(baseInput());
    const checkers = llm.calls.filter((c) => c.schemaName.endsWith('_checker'));
    expect(checkers).toHaveLength(5);
    for (const c of checkers) expect(c.system).toBe(REVIEW_SYSTEM);
    const legal = JSON.stringify(checkers.find((c) => c.schemaName === 'legal_checker')!.content);
    expect(legal).toContain('法令チェッカー');
    expect(legal).not.toContain('ビジュアルチェッカー');
  });

  it('登録資料がなければ参照資料は空で、法令の根拠は一般知識として扱うよう伝える', async () => {
    const llm = new MockLlm(responses);
    const out = await engine(llm).run(baseInput({ knowledge: { ...baseInput().knowledge, lawDocuments: [] } }));
    expect(out.knowledgeRefs).toEqual([]);
    expect(JSON.stringify(llm.calls.find((c) => c.schemaName === 'legal_checker')!.content)).toContain('登録資料なし');
  });

  it('拒否時のフォールバックで別モデルが応答したら、結果のモデル欄に併記する', async () => {
    const llm = new MockLlm(responses, { legal_checker: 'fallback-model' });
    const out = await engine(llm).run(baseInput());
    expect(out.model).toBe('model-x（フォールバック: fallback-model）');
  });

  it('画像がなければ書き起こしを省略する', async () => {
    const llm = new MockLlm(responses);
    await engine(llm).run(baseInput({ images: [] }));
    expect(llm.calls.some((c) => c.schemaName === 'material_transcription')).toBe(false);
  });

  it('一部のチェッカーが失敗しても統合まで進み、失敗を統合AIに伝える', async () => {
    const llm = new MockLlm({ ...responses, visual_checker: new Error('timeout') });
    const out = await engine(llm).run(baseInput());
    expect(out.checkerOutputs.visual).toEqual({ error: 'timeout' });
    const integ = llm.calls.find((c) => c.schemaName === 'integrated_review')!;
    expect(JSON.stringify(integ.content)).toContain('一部のチェッカーが失敗');
  });

  it('全チェッカーが失敗したらエラーにする', async () => {
    const fail = new Error('down');
    const llm = new MockLlm({
      ...responses,
      legal_checker: fail,
      expression_checker: fail,
      visual_checker: fail,
      context_checker: fail,
      evidence_checker: fail,
    });
    await expect(engine(llm).run(baseInput())).rejects.toThrow('すべてのチェッカーが失敗');
  });

  it('商材区分が不明なら、AI が要確認と判定しても総合は判定保留になる', async () => {
    const llm = new MockLlm({
      ...responses,
      integrated_review: integrated({ overall_risk: 'caution', findings: [integratedFinding({ risk: 'caution' })] }),
    });
    const out = await engine(llm).run(
      baseInput({ knowledge: { ...baseInput().knowledge, category: null } }),
    );
    expect(out.result.overall_risk).toBe('pending');
  });

  it('再審査: 前回指摘を P1.. で提示し、存在しない参照IDは新規扱いにする', async () => {
    const prev = { id: 'prev-finding-1', risk: 'high', location: '画像1', quoted_text: 'シミが消える', reason: 'x', suggestions: [] } as unknown as ReviewFindingRow;
    const llm = new MockLlm({
      ...responses,
      integrated_review: integrated({
        findings: [
          integratedFinding({ previous_ref: 'P1', resolution_status: 'unresolved' }),
          integratedFinding({ previous_ref: 'P9', resolution_status: 'partially_resolved', location: '幻の参照' }),
        ],
        previous_findings_status: [
          { ref: 'P1', status: 'unresolved', note: '残っている' },
          { ref: 'P9', status: 'resolved', note: '存在しない' },
        ],
        revision_summary: '一部未解消',
      }),
    });
    const out = await engine(llm).run(baseInput({ previousFindings: [prev] }));
    const integ = llm.calls.find((c) => c.schemaName === 'integrated_review')!;
    expect(JSON.stringify(integ.content)).toContain('P1【high】');
    expect(out.previousRefMap).toEqual({ P1: 'prev-finding-1' });
    const ghost = out.result.findings.find((f) => f.location === '幻の参照')!;
    expect(ghost.previous_ref).toBeNull();
    expect(ghost.resolution_status).toBe('new');
    expect(out.result.previous_findings_status.map((p) => p.ref)).toEqual(['P1']);
  });

  it('ナレッジの4階層を区別してプロンプトに含める', async () => {
    const llm = new MockLlm(responses);
    await engine(llm).run(baseInput());
    const text = JSON.stringify(llm.calls.find((c) => c.schemaName === 'legal_checker')!.content);
    for (const tag of ['[product_info]', '[client_rule]', '[case]', '[law_guideline]']) expect(text).toContain(tag);
  });
});
