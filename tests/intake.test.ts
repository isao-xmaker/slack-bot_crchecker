import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntakeService, type IncomingMessage } from '../src/slack/intake.js';
import type { ReviewAssetRow } from '../src/db/types.js';
import type { SlackFileMeta } from '../src/ingest/fileValidation.js';
import { ReviewService } from '../src/jobs/reviewService.js';
import { MemoryStore } from './helpers/memoryStore.js';
import { MockPoster } from './helpers/mockPoster.js';
import { silentLogger } from './helpers/fixtures.js';

const BOT = 'UBOT';
const png = (id: string): SlackFileMeta => ({
  id,
  name: `${id}.png`,
  mimetype: 'image/png',
  size: 100,
  url_private_download: `https://files.slack.com/${id}.png`,
});

function setup(opts: { approved?: boolean; channels?: string[] } = {}) {
  const store = new MemoryStore();
  const poster = new MockPoster();
  const queue = { enqueue: vi.fn(async (_id: string) => {}) };
  const service = new ReviewService({
    store,
    storage: { put: async () => {}, get: async () => new Uint8Array(), remove: async () => {} },
    engine: {} as never,
    notifier: {} as never,
    maxLawDocuments: 20,
    logger: silentLogger,
  });
  const ingest = vi.fn(async (requestId: string, files: SlackFileMeta[]) => {
    const assets: ReviewAssetRow[] = [];
    for (const f of files) {
      assets.push(await store.addAsset({ request_id: requestId, kind: 'image', slack_file_id: f.id, storage_path: `${requestId}/${f.id}.png`, mime_type: 'image/png' }));
    }
    return { assets, failures: [] as string[] };
  });
  const intake = new IntakeService({
    store,
    poster,
    queue,
    service,
    ingest,
    config: {
      reviewChannelIds: opts.channels ?? [],
      triggerKeywords: ['薬事チェック'],
      maxFileBytes: 1_000_000,
      maxFiles: 10,
      externalAiApproved: opts.approved ?? true,
    },
    logger: silentLogger,
  });
  return { store, poster, queue, ingest, intake };
}

const msg = (over: Partial<IncomingMessage> = {}): IncomingMessage => ({
  teamId: 'T1',
  channelId: 'C1',
  ts: '100.000001',
  threadTs: null,
  userId: 'U1',
  text: '薬事チェックお願いします\nシミが消える美容液',
  files: [png('F1')],
  botUserId: BOT,
  ...over,
});

describe('IntakeService.decide', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it('トリガー語もメンションもない投稿は無視する', async () => {
    expect((await s.intake.decide(msg({ text: '素材です' }), null)).kind).toBe('ignore');
  });
  it('トリガー語・メンションで新規審査', async () => {
    expect(await s.intake.decide(msg(), null)).toMatchObject({ kind: 'new', trigger: 'keyword', threadTs: '100.000001' });
    expect(await s.intake.decide(msg({ text: `<@${BOT}> 見て` }), null)).toMatchObject({ kind: 'new', trigger: 'mention' });
  });
  it('対象外チャンネルは無視する', async () => {
    const t = setup({ channels: ['C_OTHER'] });
    expect((await t.intake.decide(msg(), null)).kind).toBe('ignore');
  });
  it('チャンネルで自動審査が無効ならキーワードでは起動せず、メンションでは起動する', async () => {
    const binding = { slack_channel_id: 'C1', client_id: null, product_id: null, category_code: null, default_media: null, auto_review_enabled: false };
    expect((await s.intake.decide(msg(), binding)).kind).toBe('ignore');
    expect((await s.intake.decide(msg({ text: `<@${BOT}> 薬事チェック` }), binding)).kind).toBe('new');
  });
  it('審査済みスレッドに画像を投稿すると再審査、雑談は無視', async () => {
    const parent = await s.store.createRequest({ slack_channel_id: 'C1', slack_thread_ts: '100.000001', requested_by: 'U1', trigger: 'keyword', status: 'completed' });
    const reply = { ts: '100.000050', threadTs: '100.000001' };
    expect(await s.intake.decide(msg({ ...reply, text: '修正しました' }), null)).toMatchObject({ kind: 'rereview', parent: { id: parent.id } });
    expect((await s.intake.decide(msg({ ...reply, text: '了解です', files: [] }), null)).kind).toBe('ignore');
    expect((await s.intake.decide(msg({ ...reply, text: 'コピーだけ直したので再審査お願いします', files: [] }), null)).kind).toBe('rereview');
  });
});

describe('IntakeService.handleMessage', () => {
  it('商材区分が確定していれば受付 → 取り込み → キュー投入', async () => {
    const s = setup();
    s.store.bindings.set('C1', { slack_channel_id: 'C1', client_id: null, product_id: null, category_code: 'cosmetics', default_media: 'Meta', auto_review_enabled: true });
    await s.intake.handleMessage(msg());
    const req = [...s.store.requests.values()][0]!;
    expect(req.category_code).toBe('cosmetics');
    expect(req.copy_text).toBe('シミが消える美容液');
    expect(req.ack_message_ts).toBeTruthy();
    expect(s.ingest).toHaveBeenCalledOnce();
    expect(s.queue.enqueue).toHaveBeenCalledWith(req.id);
    expect(s.poster.posts[0]!.threadTs).toBe('100.000001');
  });

  it('同じメッセージの再送（Slack のリトライ）は二重に受け付けない', async () => {
    const s = setup();
    s.store.bindings.set('C1', { slack_channel_id: 'C1', client_id: null, product_id: null, category_code: 'cosmetics', default_media: null, auto_review_enabled: true });
    await s.intake.handleMessage(msg());
    await s.intake.handleMessage(msg());
    expect(s.store.requests.size).toBe(1);
  });

  it('商材区分が不明なら推測で審査せず、Slack 上で確認する', async () => {
    const s = setup();
    await s.intake.handleMessage(msg());
    const req = [...s.store.requests.values()][0]!;
    expect(req.status).toBe('needs_info');
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.poster.allText()).toContain('情報を入力して審査');

    // 「不明のまま審査」で判定保留ありの審査へ
    await s.intake.proceedWithoutCategory(req.id, 'U2');
    expect(s.queue.enqueue).toHaveBeenCalledWith(req.id);
  });

  it('外部AI送信が未承認なら審査を実行せず blocked にする', async () => {
    const s = setup({ approved: false });
    await s.intake.handleMessage(msg());
    const req = [...s.store.requests.values()][0]!;
    expect(req.status).toBe('blocked');
    expect(s.ingest).not.toHaveBeenCalled();
    expect(s.queue.enqueue).not.toHaveBeenCalled();
    expect(s.poster.allText()).toContain('EXTERNAL_AI_SENDING_APPROVED');
  });

  it('画像もコピーもない依頼は失敗として案内する', async () => {
    const s = setup();
    s.store.bindings.set('C1', { slack_channel_id: 'C1', client_id: null, product_id: null, category_code: 'cosmetics', default_media: null, auto_review_enabled: true });
    await s.intake.handleMessage(msg({ text: '薬事チェックお願いします', files: [] }));
    expect([...s.store.requests.values()][0]!.status).toBe('failed');
    expect(s.queue.enqueue).not.toHaveBeenCalled();
  });

  it('再審査: 前回の条件を引き継ぎ、コピーだけの修正なら前回の画像を再利用する', async () => {
    const s = setup();
    const parent = await s.store.createRequest({
      slack_channel_id: 'C1', slack_thread_ts: '100.000001', requested_by: 'U1', trigger: 'keyword',
      status: 'completed', category_code: 'cosmetics', media: 'Meta', copy_text: '旧コピー',
    });
    await s.store.addAsset({ request_id: parent.id, kind: 'image', storage_path: 'p/a.png', mime_type: 'image/png', expires_at: '2099-01-01T00:00:00Z' });

    await s.intake.handleMessage(msg({ ts: '100.000099', threadTs: '100.000001', text: '再審査お願いします\nシミ対策美容液', files: [] }));
    const child = [...s.store.requests.values()].find((r) => r.parent_request_id === parent.id)!;
    expect(child).toMatchObject({ trigger: 'rereview', revision_no: 2, category_code: 'cosmetics', media: 'Meta', copy_text: 'シミ対策美容液', slack_thread_ts: '100.000001' });
    const assets = await s.store.listAssets(child.id);
    expect(assets).toHaveLength(1);
    expect(assets[0]!.storage_path).toBe('p/a.png');
    expect(assets[0]!.expires_at).toBe('2099-01-01T00:00:00Z');
    expect(s.queue.enqueue).toHaveBeenCalledWith(child.id);
  });
});
