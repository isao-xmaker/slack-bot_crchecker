import { describe, expect, it } from 'vitest';
import { findCategory } from '../src/knowledge/categories.js';
import { loadConfig, rulesFor } from '../src/knowledge/clientConfig.js';
import type { LawDocument } from '../src/knowledge/lawLibrary.js';
import { PROMPT_VERSION, REVIEW_SYSTEM } from '../src/review/prompts.js';
import { Reviewer, type ReviewContext, type ReviewInput } from '../src/review/reviewer.js';
import { exampleConfigDir, MockLlm, reviewFinding, reviewResult, textOf } from './helpers/fixtures.js';

const law: LawDocument = {
  key: 'tekisei',
  fileId: 'file_law',
  title: '医薬品等適正広告基準',
  issuer: '厚生労働省',
  docType: 'notice',
  effectiveFrom: '2017-09-29',
  effectiveTo: null,
  categories: ['quasi_drug'],
};

function context(o: Partial<ReviewContext> = {}): ReviewContext {
  const client = loadConfig(exampleConfigDir()).clients.get('sample')!;
  return {
    client,
    product: client.products[0]!,
    category: findCategory('quasi_drug'),
    media: 'Meta',
    rules: rulesFor(client, 'Meta'),
    cases: client.cases,
    lawDocuments: [law],
    ...o,
  };
}

const input = (o: Partial<ReviewInput> = {}): ReviewInput => ({
  copyText: '今だけ半額！シミが消える美容液',
  images: [{ label: '画像1: banner.png', mediaType: 'image/png', base64: 'AAAA' }],
  context: context(),
  previous: null,
  ...o,
});

describe('Reviewer', () => {
  it('1回の呼び出しで、資料 → 画像 → 依頼ごとの情報 の順に送る（プロンプトキャッシュのため）', async () => {
    const llm = new MockLlm({ review: reviewResult() });
    const out = await new Reviewer(llm, { model: 'model-x', effort: 'high' }).run(input());
    expect(llm.calls).toHaveLength(1);
    const call = llm.calls[0]!;
    expect(call.system).toBe(REVIEW_SYSTEM);
    expect(call.effort).toBe('high');
    expect(call.content.map((c) => c.type)).toEqual(['document', 'text', 'image', 'text']);
    expect(call.content[0]).toMatchObject({ type: 'document', fileId: 'file_law' });
    expect(out.promptVersion).toBe(PROMPT_VERSION);
    expect(out.lawDocumentKeys).toEqual(['tekisei']);
  });

  it('ナレッジの4階層をタグで区別して渡す', async () => {
    const llm = new MockLlm({ review: reviewResult() });
    await new Reviewer(llm, { model: 'm' }).run(input());
    const text = textOf(llm.calls[0]!.content);
    for (const tag of ['[product_info]', '[client_rule]', '[case]', '[law_guideline]']) expect(text).toContain(tag);
    expect(text).toContain('メラニンの生成を抑え'); // 訴求可能範囲
    expect(text).toContain('最上級表現の禁止'); // ルール
    expect(text).toContain('医薬品等適正広告基準'); // 資料
    expect(text).toContain('医薬部外品（quasi_drug）');
  });

  it('依頼ごとに変わる情報を system に入れない', async () => {
    const llm = new MockLlm({ review: reviewResult() });
    await new Reviewer(llm, { model: 'm' }).run(input());
    expect(llm.calls[0]!.system).not.toContain('サンプル化粧品');
    expect(llm.calls[0]!.system).not.toContain('シミが消える美容液');
  });

  it('クライアント未指定なら、商品・ルール・事例は「登録なし」として渡す', async () => {
    const llm = new MockLlm({ review: reviewResult() });
    await new Reviewer(llm, { model: 'm' }).run(input({ context: context({ client: null, product: null, rules: [], cases: [] }) }));
    const text = textOf(llm.calls[0]!.content);
    expect(text).not.toContain('サンプル化粧品');
    expect(text).toContain('商品が特定されていない');
  });

  it('区分不明なら、AI の判定にかかわらず判定保留にする（ガードレール適用）', async () => {
    const llm = new MockLlm({ review: reviewResult({ findings: [reviewFinding({ risk: 'caution' })], overall_risk: 'caution' }) });
    const out = await new Reviewer(llm, { model: 'm' }).run(input({ context: context({ category: findCategory('不明') }) }));
    expect(out.result.overall_risk).toBe('pending');
    expect(textOf(llm.calls[0]!.content)).toContain('判定保留');
  });

  it('資料がなければ、法令の根拠は一般知識として扱うよう伝える', async () => {
    const llm = new MockLlm({ review: reviewResult() });
    await new Reviewer(llm, { model: 'm' }).run(input({ context: context({ lawDocuments: [] }) }));
    expect(llm.calls[0]!.content.some((c) => c.type === 'document')).toBe(false);
    expect(textOf(llm.calls[0]!.content)).toContain('登録資料なし');
  });

  it('再審査では前回結果と指摘件数を渡し、範囲外の前回番号は新規扱いにする', async () => {
    const llm = new MockLlm({ review: reviewResult({ findings: [reviewFinding({ previous_ref: '#3', resolution_status: 'unresolved' })] }) });
    const out = await new Reviewer(llm, { model: 'm' }).run(input({ previous: { text: '#1 シミが消える', findingCount: 2 } }));
    const text = textOf(llm.calls[0]!.content);
    expect(text).toContain('#1〜#2');
    expect(text).toContain('#1 シミが消える');
    expect(out.result.findings[0]).toMatchObject({ previous_ref: null, resolution_status: 'new' });
  });
});
