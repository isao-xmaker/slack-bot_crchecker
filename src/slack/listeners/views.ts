import type { App } from '@slack/bolt';
import type { ViewStateValue } from '@slack/bolt';
import type { Store } from '../../db/repository.js';
import type { FeedbackVerdict } from '../../db/types.js';
import type { SlackFileMeta } from '../../ingest/fileValidation.js';
import type { Logger } from '../../util/logger.js';
import { IDS } from '../ids.js';
import type { IntakeService } from '../intake.js';
import type { Poster } from '../poster.js';
import type { RequestModalMetadata } from '../views/requestModal.js';

type Values = Record<string, Record<string, ViewStateValue>>;

const get = (v: Values, id: string): ViewStateValue | undefined => v[id]?.[id];

export function registerViews(app: App, deps: { store: Store; intake: IntakeService; poster: Poster; logger: Logger }) {
  const { store, intake, poster, logger } = deps;

  app.view(IDS.requestModal, async ({ ack, view, body }) => {
    const meta = JSON.parse(view.private_metadata) as RequestModalMetadata;
    const v = view.state.values as Values;
    const productId = get(v, IDS.product)?.selected_option?.value ?? null;
    const clientId = get(v, IDS.client)?.selected_option?.value ?? null;
    const categoryCode = get(v, IDS.category)?.selected_option?.value ?? null;
    const media = get(v, IDS.media)?.selected_option?.value ?? null;
    const targets = (get(v, IDS.targets)?.selected_options ?? []).map((o) => o.value);
    const copy = get(v, IDS.copy)?.value?.trim() || null;
    const extra = get(v, IDS.extra)?.value?.trim() || null;
    const files: SlackFileMeta[] = (get(v, IDS.files)?.files ?? []).map((f) => ({
      id: f.id,
      name: f.name,
      mimetype: f.mimetype,
      filetype: f.filetype,
      size: f.size,
      url_private_download: f.url_private_download,
      url_private: f.url_private,
    }));

    // 入力検証（エラーはモーダル上に表示）
    const errors: Record<string, string> = {};
    if (!productId && !categoryCode) errors[IDS.category] = '商品を選ばない場合は商材区分を選んでください（不明な場合は「不明」）。';
    if (!meta.requestId && files.length === 0 && !copy) errors[IDS.copy] = '画像またはコピーのどちらかを入力してください。';
    if (Object.keys(errors).length > 0) {
      await ack({ response_action: 'errors', errors });
      return;
    }
    await ack();

    try {
      await intake.handleModal({
        teamId: body.team?.id ?? null,
        channelId: meta.channelId,
        userId: body.user.id,
        requestId: meta.requestId,
        productId,
        clientId,
        categoryCode,
        media,
        targets,
        copy,
        extra,
        files,
      });
    } catch (e) {
      logger.error({ err: String(e) }, 'failed to handle request modal');
      await poster
        .ephemeral(meta.channelId, body.user.id, '審査依頼の受付に失敗しました。Bot がチャンネルに参加しているか確認してください。')
        .catch(() => undefined);
    }
  });

  app.view(IDS.feedbackModal, async ({ ack, view, body }) => {
    await ack();
    const meta = JSON.parse(view.private_metadata) as {
      requestId: string;
      findingId: string | null;
      verdict: FeedbackVerdict;
      channelId: string;
      threadTs: string;
    };
    const comment = (view.state.values as Values)[IDS.comment]?.[IDS.comment]?.value?.trim() || null;
    try {
      const id = await store.addFeedback({
        request_id: meta.requestId,
        finding_id: meta.findingId,
        slack_user_id: body.user.id,
        verdict: meta.verdict,
        comment,
      });
      await store.audit(body.user.id, 'feedback.submitted', 'review_feedback', id, { verdict: meta.verdict });
      await poster.ephemeral(meta.channelId, body.user.id, 'フィードバックを記録しました。責任者の承認後にナレッジへ反映されます。', meta.threadTs);
    } catch (e) {
      logger.error({ err: String(e) }, 'failed to save feedback');
    }
  });
}
