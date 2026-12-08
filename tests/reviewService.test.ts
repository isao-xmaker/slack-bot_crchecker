import { describe, expect, it } from 'vitest';
import { ReviewService, type ReviewNotifier } from '../src/jobs/reviewService.js';
import { ReviewEngine } from '../src/review/engine.js';
import { SlackNotifier } from '../src/slack/notifier.js';
import { checkerOutput, integrated, integratedFinding, material, MockLlm, silentLogger } from './helpers/fixtures.js';
import { MemoryStore } from './helpers/memoryStore.js';
import { MockPoster } from './helpers/mockPoster.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function setup(integratedResponse: unknown = integrated()) {
  const store = new MemoryStore();
  const poster = new MockPoster();
  const llm = new MockLlm({
    material_transcription: material,
    legal_checker: checkerOutput,
    expression_checker: checkerOutput,
    visual_checker: checkerOutput,
    context_checker: checkerOutput,
    evidence_checker: checkerOutput,
    integrated_review: integratedResponse,
  });
  const notifier: ReviewNotifier = new SlackNotifier(poster, silentLogger);
  const service = new ReviewService({
    store,
    storage: { put: async () => {}, get: async () => PNG, remove: async () => {} },
    engine: new ReviewEngine(llm, { reviewModel: 'model-x' }),
    notifier,
    maxLawDocuments: 20,
    logger: silentLogger,
  });
  return { store, poster, llm, service };
}

describe('ReviewService.execute', () => {
  it('審査を実行し、結果・指摘を保存してスレッドに返信する', async () => {
    const { store, poster, service } = setup();
    const req = await store.createRequest({ slack_channel_id: 'C1', slack_thread_ts: '1.0', requested_by: 'U1', trigger: 'keyword', category_code: 'cosmetics', copy_text: 'シミが消える' });
    await store.updateRequest(req.id, { ack_message_ts: '1.1' });
    await store.addAsset({ request_id: req.id, kind: 'image', storage_path: 'x.png', mime_type: 'image/png', file_name: 'banner.png' });

    await service.execute(req.id);

    const done = (await store.getRequest(req.id))!;
    expect(done.status).toBe('completed');
    expect(done.overall_risk).toBe('high');
    expect(done.result_message_ts).toBeTruthy();
    expect(store.results).toHaveLength(1);
    expect(store.results[0]!.prompt_version).toBeTruthy();
    expect(store.findings).toHaveLength(1);
    expect(poster.posts.every((p) => p.threadTs === '1.0')).toBe(true);
    expect(poster.allText()).toContain('審査が完了しました');
    expect(store.audits.map((a) => a.action)).toEqual(['review.started', 'review.completed']);
  });

  it('再審査: 前回指摘と DB 上で紐づける', async () => {
    const { store, service } = setup(
      integrated({ findings: [integratedFinding({ previous_ref: 'P1', resolution_status: 'unresolved' })], previous_findings_status: [{ ref: 'P1', status: 'unresolved', note: '' }] }),
    );
    const parent = await store.createRequest({ slack_channel_id: 'C1', slack_thread_ts: '1.0', requested_by: 'U1', trigger: 'keyword', category_code: 'cosmetics', copy_text: 'a', status: 'completed' });
    const { findings: prev } = await store.saveResult({ request_id: parent.id } as never, [
      { seq: 1, risk: 'high', scope: 'expression', issue_type: 'legal', legal_or_operational: 'legal', checkers: [], location: 'x', quoted_text: 'x', reason: 'x', consumer_impression: null, basis: [], missing_info: [], suggestions: [], requires_human_review: true, human_reviewer_roles: [], previous_finding_id: null, resolution_status: 'new' },
    ]);
    const child = await store.createRequest({ slack_channel_id: 'C1', slack_thread_ts: '1.0', requested_by: 'U1', trigger: 'rereview', category_code: 'cosmetics', copy_text: 'b', parent_request_id: parent.id, revision_no: 2 });

    await service.execute(child.id);
    const f = (await store.listFindings(child.id))[0]!;
    expect(f.previous_finding_id).toBe(prev[0]!.id);
    expect(f.resolution_status).toBe('unresolved');
  });

  it('失敗時は failed にし、利用者には内部エラーの詳細を出さない', async () => {
    const { store, poster, service } = setup(new Error('internal secret detail'));
    const req = await store.createRequest({ slack_channel_id: 'C1', slack_thread_ts: '1.0', requested_by: 'U1', trigger: 'keyword', category_code: 'cosmetics', copy_text: 'x' });
    await service.execute(req.id);
    const r = (await store.getRequest(req.id))!;
    expect(r.status).toBe('failed');
    expect(r.error_message).toContain('internal secret detail');
    expect(poster.allText()).not.toContain('internal secret detail');
    expect(poster.allText()).toContain('審査中にエラーが発生しました');
  });

  it('画像もコピーもなければ、理由を伝えて失敗にする', async () => {
    const { store, poster, service } = setup();
    const req = await store.createRequest({ slack_channel_id: 'C1', slack_thread_ts: '1.0', requested_by: 'U1', trigger: 'keyword', category_code: 'cosmetics' });
    await service.execute(req.id);
    expect((await store.getRequest(req.id))!.status).toBe('failed');
    expect(poster.allText()).toContain('審査対象の画像・コピーが見つかりませんでした');
  });
});

describe('ReviewService.loadKnowledge', () => {
  it('過去事例は同じクライアントと共通事例だけを使い、他クライアントの事例を混ぜない', async () => {
    const { store, service } = setup();
    const base = { category_code: 'cosmetics', media: null, outcome: 'rejected' as const, expression_before: 'x', expression_after: null, reason: null, decided_at: null };
    store.cases.push(
      { ...base, id: 'own', client_id: 'client-A', approval_status: 'approved' } as never,
      { ...base, id: 'shared', client_id: null, approval_status: 'approved' } as never,
      { ...base, id: 'other', client_id: 'client-B', approval_status: 'approved' } as never,
      { ...base, id: 'unapproved', client_id: 'client-A', approval_status: 'pending' } as never,
    );
    const k = await service.loadKnowledge({ client_id: 'client-A', product_id: null, category_code: 'cosmetics', media: null });
    expect(k.cases.map((c) => c.id).sort()).toEqual(['own', 'shared']);
  });
  it('法令資料は現行・登録済みで商材区分に該当するものを、Files API の file_id 付きで渡す', async () => {
    const { store, service } = setup();
    const d = { doc_key: null, doc_type: 'guideline', issuer: '厚生労働省', source_url: null, effective_from: null, effective_to: null, status: 'active' as const };
    store.lawDocuments.push(
      { ...d, id: 'k1', title: '医薬品等適正広告基準', applies_to_categories: [], anthropic_file_id: 'file_1' },
      { ...d, id: 'k2', title: '食品の通知', applies_to_categories: ['health_food'], anthropic_file_id: 'file_2' },
      { ...d, id: 'k3', title: '旧版', applies_to_categories: [], anthropic_file_id: 'file_3', status: 'superseded' },
    );
    const k = await service.loadKnowledge({ client_id: null, product_id: null, category_code: 'cosmetics', media: null });
    expect(k.lawDocuments.map((x) => [x.id, x.fileId])).toEqual([['k1', 'file_1']]);
  });
});
