import { describe, expect, it } from 'vitest';
import { findCategory } from '../src/knowledge/categories.js';
import { loadConfig, rulesFor } from '../src/knowledge/clientConfig.js';
import type { LawDocument } from '../src/knowledge/lawLibrary.js';
import { PROMPT_VERSION, REVIEW_SYSTEM } from '../src/review/prompts.js';
import { Reviewer, type LpInput, type ReviewContext, type ReviewInput, type VideoInput } from '../src/review/reviewer.js';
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
  videos: [],
  lps: [],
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

  const video = (o: Partial<VideoInput> = {}): VideoInput => ({
    label: '動画1: ad.mp4',
    durationSec: 15,
    frames: [
      { atSec: 0, mediaType: 'image/jpeg', base64: 'F0' },
      { atSec: 14.9, mediaType: 'image/jpeg', base64: 'F1' },
    ],
    audio: { status: 'transcribed', transcript: { text: 'これを飲めば日本一きれいに', segments: [{ start: 3, end: 6.5, text: 'これを飲めば日本一きれいに' }] }, by: 'openai:gpt-transcribe' },
    ...o,
  });
  const lp = (o: Partial<LpInput> = {}): LpInput => ({
    label: 'LP1',
    url: 'https://lp.example.com/a',
    finalUrl: 'https://lp.example.com/a/',
    title: '薬用美白美容液',
    viewport: 'mobile',
    pageHeight: 3000,
    screenshots: [
      { fromY: 0, toY: 780, mediaType: 'image/jpeg', base64: 'S0' },
      { fromY: 780, toY: 1560, mediaType: 'image/jpeg', base64: 'S1' },
    ],
    text: '定期コース初回980円\n※2回目以降 3,980円',
    textTruncated: false,
    ...o,
  });

  it('動画はコマを時刻つきで、LP はスクリーンショットを位置つきで送り、書き起こしと本文を依頼に含める', async () => {
    const llm = new MockLlm({ review: reviewResult() });
    await new Reviewer(llm, { model: 'm' }).run(input({ videos: [video()], lps: [lp()] }));
    const content = llm.calls[0]!.content;
    expect(content.filter((c) => c.type === 'image')).toHaveLength(5);
    const text = textOf(content);
    expect(text).toContain('【動画1: ad.mp4 0:14 のコマ】');
    expect(text).toContain('【LP1 スクリーンショット 2/2（上から 780〜1560px）】');
    expect(text).toContain('[0:03〜0:06] これを飲めば日本一きれいに');
    expect(text).toContain('定期コース初回980円');
    expect(text).toContain('転送先: https://lp.example.com/a/');
    expect(text).toContain('それより下は画像なし');
    // 動画・LP の内容は依頼ごとに変わるので、最後のテキスト（キャッシュ対象の後ろ）に入れる
    expect(content.at(-1)!.type).toBe('text');
  });

  it('ナレーションを書き起こせなかった動画は、音声を審査できていないと伝える', async () => {
    const llm = new MockLlm({ review: reviewResult() });
    await new Reviewer(llm, { model: 'm' }).run(input({ videos: [video({ audio: { status: 'not_configured' } })] }));
    expect(textOf(llm.calls[0]!.content)).toContain('ナレーションは審査できていない');
  });

  it('ナレーションや LP 本文にある禁止キーワードも検出し、長い本文は前後だけを引用する', async () => {
    const llm = new MockLlm({ review: reviewResult({ image_texts: [], findings: [] }) });
    const longText = `${'あ'.repeat(500)}業界最安値${'い'.repeat(500)}`;
    const out = await new Reviewer(llm, { model: 'm' }).run(input({ copyText: null, videos: [video()], lps: [lp({ text: longText })] }));
    const text = textOf(llm.calls[0]!.content);
    expect(text).toContain('「日本一」が 動画1: ad.mp4 ナレーション に含まれる');
    const lpFinding = out.result.findings.find((f) => f.location === 'LP1 本文')!;
    expect(lpFinding.quoted_text).toContain('業界最安値');
    expect(lpFinding.quoted_text!.length).toBeLessThan(200);
  });

  it('画像の合計が API の上限を超える場合は、送る前に分けて依頼するよう伝える', async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ atSec: i, mediaType: 'image/jpeg' as const, base64: 'x' }));
    const llm = new MockLlm({ review: reviewResult() });
    await expect(new Reviewer(llm, { model: 'm' }).run(input({ videos: [video({ frames: many })] }))).rejects.toThrow('素材を分けて');
    expect(llm.calls).toHaveLength(0);
  });
});
