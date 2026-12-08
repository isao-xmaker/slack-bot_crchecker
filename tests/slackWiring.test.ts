import { App, type Receiver } from '@slack/bolt';
import { describe, expect, it, vi } from 'vitest';
import type { IntakeService } from '../src/slack/intake.js';
import { registerActions } from '../src/slack/listeners/actions.js';
import { registerMessageListener } from '../src/slack/listeners/message.js';
import { registerViews } from '../src/slack/listeners/views.js';
import { IDS } from '../src/slack/ids.js';
import { silentLogger } from './helpers/fixtures.js';
import { MemoryStore } from './helpers/memoryStore.js';
import { MockPoster } from './helpers/mockPoster.js';

/** Bolt に Slack からの生ペイロードを流し込み、リスナーの配線とパースを確認する */
class FakeReceiver implements Receiver {
  init() {}
  async start() {}
  async stop() {}
}

function setup() {
  const store = new MemoryStore();
  const poster = new MockPoster();
  const intake = {
    handleMessage: vi.fn(async () => {}),
    handleModal: vi.fn(async () => {}),
    proceedWithoutCategory: vi.fn(async () => {}),
  } as unknown as IntakeService & {
    handleMessage: ReturnType<typeof vi.fn>;
    handleModal: ReturnType<typeof vi.fn>;
  };
  const app = new App({
    receiver: new FakeReceiver(),
    authorize: async () => ({ botToken: 'xoxb-test', botUserId: 'UBOT', botId: 'BBOT' }),
  });
  registerMessageListener(app, intake, silentLogger);
  registerViews(app, { store, intake, poster, logger: silentLogger });
  registerActions(app, { store, intake, poster, logger: silentLogger });
  return { app, store, poster, intake };
}

async function dispatch(app: App, body: Record<string, unknown>) {
  const ack = vi.fn(async (_r?: unknown) => {});
  await app.processEvent({ body, ack });
  return ack;
}

const eventBody = (event: Record<string, unknown>) => ({
  type: 'event_callback',
  team_id: 'T1',
  api_app_id: 'A1',
  event_id: 'Ev1',
  event_time: 1,
  event: { channel_type: 'channel', event_ts: event.ts, ...event },
});

describe('Slack listener wiring', () => {
  it('ファイル付き投稿を IntakeService に渡す（ファイル情報・スレッド・Bot ID を含む）', async () => {
    const { app, intake } = setup();
    await dispatch(
      app,
      eventBody({
        type: 'message',
        subtype: 'file_share',
        channel: 'C1',
        user: 'U1',
        ts: '100.1',
        text: '<@UBOT> 薬事チェック',
        files: [{ id: 'F1', name: 'a.png', mimetype: 'image/png', filetype: 'png', size: 10, url_private_download: 'https://files.slack.com/a.png' }],
      }),
    );
    expect(intake.handleMessage).toHaveBeenCalledOnce();
    expect(intake.handleMessage.mock.calls[0]![0]).toMatchObject({
      teamId: 'T1',
      channelId: 'C1',
      ts: '100.1',
      threadTs: null,
      userId: 'U1',
      botUserId: 'UBOT',
      files: [{ id: 'F1', mimetype: 'image/png', url_private_download: 'https://files.slack.com/a.png' }],
    });
  });

  it('Bot 自身の投稿・編集イベントは無視する', async () => {
    const { app, intake } = setup();
    await dispatch(app, eventBody({ type: 'message', channel: 'C1', user: 'U1', bot_id: 'B9', ts: '1.1', text: '薬事チェック' }));
    await dispatch(app, eventBody({ type: 'message', subtype: 'message_changed', channel: 'C1', ts: '1.2', message: {}, previous_message: {} }));
    expect(intake.handleMessage).not.toHaveBeenCalled();
  });

  const viewBody = (values: Record<string, unknown>, meta: Record<string, unknown> = { channelId: 'C1' }) => ({
    type: 'view_submission',
    team: { id: 'T1' },
    user: { id: 'U1' },
    api_app_id: 'A1',
    view: {
      id: 'V1',
      callback_id: IDS.requestModal,
      private_metadata: JSON.stringify(meta),
      state: { values },
    },
  });

  it('依頼モーダル: 商品も区分も未選択、画像もコピーもない場合はモーダル上にエラーを返す', async () => {
    const { app, intake } = setup();
    const ack = await dispatch(app, viewBody({}));
    expect(ack).toHaveBeenCalledWith({
      response_action: 'errors',
      errors: { [IDS.category]: expect.any(String), [IDS.copy]: expect.any(String) },
    });
    expect(intake.handleModal).not.toHaveBeenCalled();
  });

  it('依頼モーダル: 入力値をパースして IntakeService に渡す', async () => {
    const { app, intake } = setup();
    const ack = await dispatch(
      app,
      viewBody({
        [IDS.category]: { [IDS.category]: { type: 'static_select', selected_option: { value: 'cosmetics' } } },
        [IDS.media]: { [IDS.media]: { type: 'static_select', selected_option: { value: 'TikTok' } } },
        [IDS.targets]: { [IDS.targets]: { type: 'checkboxes', selected_options: [{ value: 'banner' }, { value: 'copy' }] } },
        [IDS.copy]: { [IDS.copy]: { type: 'plain_text_input', value: '  シミ対策  ' } },
        [IDS.files]: { [IDS.files]: { type: 'file_input', files: [{ id: 'F1', name: 'a.png', mimetype: 'image/png', url_private_download: 'https://files.slack.com/a.png' }] } },
      }),
    );
    expect(ack).toHaveBeenCalledWith();
    expect(intake.handleModal.mock.calls[0]![0]).toMatchObject({
      channelId: 'C1',
      userId: 'U1',
      categoryCode: 'cosmetics',
      media: 'TikTok',
      targets: ['banner', 'copy'],
      copy: 'シミ対策',
      productId: null,
      files: [{ id: 'F1' }],
    });
  });

  it('指摘へのフィードバック（オーバーフローメニュー）を記録する', async () => {
    const { app, store, poster } = setup();
    const req = await store.createRequest({ slack_channel_id: 'C1', slack_thread_ts: '1.0', requested_by: 'U1', trigger: 'keyword' });
    const { findings } = await store.saveResult({ request_id: req.id } as never, [
      { seq: 3, risk: 'high', scope: 'expression', issue_type: 'legal', legal_or_operational: 'legal', checkers: [], location: 'x', quoted_text: 'x', reason: 'x', consumer_impression: null, basis: [], missing_info: [], suggestions: [], requires_human_review: true, human_reviewer_roles: [], previous_finding_id: null, resolution_status: 'new' },
    ]);
    const ack = await dispatch(app, {
      type: 'block_actions',
      team: { id: 'T1' },
      user: { id: 'U2' },
      api_app_id: 'A1',
      trigger_id: 'trig',
      channel: { id: 'C1' },
      container: { type: 'message', message_ts: '1.5', channel_id: 'C1' },
      message: { ts: '1.5', thread_ts: '1.0' },
      actions: [{ type: 'overflow', action_id: IDS.findingFeedback, block_id: 'b', selected_option: { value: `over_detection|${findings[0]!.id}` }, action_ts: '1' }],
    });
    expect(ack).toHaveBeenCalled();
    expect(store.feedback).toHaveLength(1);
    expect(store.feedback[0]).toMatchObject({ verdict: 'over_detection', slack_user_id: 'U2', finding_id: findings[0]!.id, approval_status: 'pending' });
    expect(poster.ephemerals[0]!.text).toContain('指摘#3');
  });
});
