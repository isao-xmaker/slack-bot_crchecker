import type { App, BlockAction, ButtonAction, OverflowAction } from '@slack/bolt';
import type { Store } from '../../db/repository.js';
import type { FeedbackVerdict } from '../../db/types.js';
import { decideFeedback } from '../../jobs/feedbackService.js';
import type { Logger } from '../../util/logger.js';
import { VERDICT_LABEL } from '../blocks/labels.js';
import { IDS } from '../ids.js';
import type { IntakeService } from '../intake.js';
import type { Poster } from '../poster.js';
import { buildFeedbackModal, buildRequestModal } from '../views/requestModal.js';
import { loadModalData } from './command.js';

const QUICK_VERDICTS: FeedbackVerdict[] = ['valid', 'over_detection', 'suggestion_adopted'];

function threadOf(body: BlockAction): { channelId: string; threadTs: string } | null {
  const channelId = body.channel?.id;
  const ts = body.message?.thread_ts ?? body.message?.ts;
  return channelId && typeof ts === 'string' ? { channelId, threadTs: ts } : null;
}

export function registerActions(app: App, deps: { store: Store; intake: IntakeService; poster: Poster; logger: Logger }) {
  const { store, intake, poster, logger } = deps;

  // 指摘ごとのフィードバック（妥当／過剰判定／修正案採用／コメント）
  app.action<BlockAction<OverflowAction>>(IDS.findingFeedback, async ({ ack, body, action, client }) => {
    await ack();
    const [verdict, findingId] = action.selected_option.value.split('|') as [FeedbackVerdict, string];
    const where = threadOf(body);
    const finding = await store.getFinding(findingId);
    if (!where || !finding) return;

    if (!QUICK_VERDICTS.includes(verdict)) {
      await client.views.open({
        trigger_id: body.trigger_id,
        view: buildFeedbackModal(
          { requestId: finding.request_id, findingId, verdict, channelId: where.channelId, threadTs: where.threadTs },
          `指摘#${finding.seq}へのコメント`,
        ),
      });
      return;
    }
    const id = await store.addFeedback({
      request_id: finding.request_id,
      finding_id: findingId,
      slack_user_id: body.user.id,
      verdict,
      comment: null,
    });
    await store.audit(body.user.id, 'feedback.submitted', 'review_feedback', id, { verdict });
    await poster.ephemeral(
      where.channelId,
      body.user.id,
      `指摘#${finding.seq} を「${VERDICT_LABEL[verdict]}」として記録しました。責任者の承認後にナレッジへ反映されます。`,
      where.threadTs,
    );
  });

  // 見逃し・コメントの報告
  app.action<BlockAction<ButtonAction>>(IDS.reportMissed, async ({ ack, body, action, client }) => {
    await ack();
    const where = threadOf(body);
    if (!where || !action.value) return;
    await client.views.open({
      trigger_id: body.trigger_id,
      view: buildFeedbackModal(
        { requestId: action.value, findingId: null, verdict: 'missed', channelId: where.channelId, threadTs: where.threadTs },
        '見逃し・コメントの報告',
      ),
    });
  });

  // 不足情報の入力
  app.action<BlockAction<ButtonAction>>(IDS.openRequestModal, async ({ ack, body, action, client }) => {
    await ack();
    const where = threadOf(body);
    if (!where || !action.value) return;
    const req = await store.getRequest(action.value);
    if (!req || req.status !== 'needs_info') {
      await poster.ephemeral(where.channelId, body.user.id, 'この依頼はすでに受付済みです。', where.threadTs);
      return;
    }
    const data = await loadModalData(store, body.user.id, where.channelId);
    await client.views.open({
      trigger_id: body.trigger_id,
      view: buildRequestModal(
        { channelId: where.channelId, requestId: req.id, threadTs: req.slack_thread_ts },
        {
          ...data,
          completingExisting: true,
          prefill: { productId: req.product_id, clientId: req.client_id, categoryCode: req.category_code, media: req.media },
        },
      ),
    });
  });

  // 商材区分不明のまま審査
  app.action<BlockAction<ButtonAction>>(IDS.proceedWithoutCategory, async ({ ack, body, action }) => {
    await ack();
    if (!action.value) return;
    try {
      await intake.proceedWithoutCategory(action.value, body.user.id);
    } catch (e) {
      logger.error({ err: String(e) }, 'failed to proceed without category');
    }
  });

  // 責任者によるフィードバック承認・却下
  for (const [actionId, decision] of [
    [IDS.feedbackApprove, 'approved'],
    [IDS.feedbackReject, 'rejected'],
  ] as const) {
    app.action<BlockAction<ButtonAction>>(actionId, async ({ ack, body, action, respond }) => {
      await ack();
      if (!action.value) return;
      const res = await decideFeedback(store, action.value, decision, body.user.id);
      const text = !res.ok
        ? `⚠️ ${res.reason}`
        : decision === 'rejected'
          ? 'フィードバックを却下しました。'
          : res.applied === 'creative_case'
            ? '承認し、表現事例としてナレッジに反映しました。'
            : '承認しました（表現が特定できないため、必要に応じてクライアントルール・事例に手動で登録してください）。';
      await respond({ response_type: 'ephemeral', replace_original: false, text });
    });
  }
}
