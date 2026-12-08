import type { App, BlockAction, OverflowAction } from '@slack/bolt';
import type { JsonlWriter } from '../util/jsonl.js';
import type { Logger } from '../util/logger.js';
import { FEEDBACK_ACTION } from './blocks/result.js';
import { recordFeedback } from './feedback.js';
import type { ReviewHandler, SlackApi } from './handler.js';
import { toFileMeta } from './slackApi.js';

export function registerListeners(
  app: App,
  deps: { handler: ReviewHandler; slack: SlackApi; feedbackLog: Pick<JsonlWriter, 'append'>; logger: Logger },
) {
  const { handler, slack, feedbackLog, logger } = deps;

  app.event('message', async ({ event, context }) => {
    // 通常投稿とファイル付き投稿のみ対象（編集・削除・Bot 投稿・参加通知などは無視）
    if (event.subtype !== undefined && event.subtype !== 'file_share') return;
    if ('bot_id' in event && event.bot_id) return;
    if (!('user' in event) || !event.user) return;

    try {
      await handler.handleMessage({
        channelId: event.channel,
        ts: event.ts,
        threadTs: 'thread_ts' in event && event.thread_ts ? event.thread_ts : null,
        userId: event.user,
        text: ('text' in event && event.text) || '',
        files: ('files' in event && Array.isArray(event.files) ? event.files : []).map(toFileMeta),
        botUserId: context.botUserId ?? null,
        botId: context.botId ?? null,
      });
    } catch (e) {
      logger.error({ err: String(e), channel: event.channel, ts: event.ts }, 'failed to handle message');
    }
  });

  // 指摘ごとのフィードバック（…メニュー）
  app.action<BlockAction<OverflowAction>>(FEEDBACK_ACTION, async ({ ack, body, action }) => {
    await ack();
    const channelId = body.channel?.id ?? null;
    const messageTs = typeof body.message?.ts === 'string' ? body.message.ts : null;
    const threadTs = typeof body.message?.thread_ts === 'string' ? body.message.thread_ts : messageTs;
    try {
      const reply = await recordFeedback(
        {
          value: action.selected_option.value,
          userId: body.user.id,
          channelId,
          messageTs,
          threadTs,
          blocks: Array.isArray(body.message?.blocks) ? (body.message.blocks as unknown[]) : [],
        },
        feedbackLog,
      );
      if (reply && channelId) await slack.ephemeral(channelId, body.user.id, reply, threadTs ?? undefined);
    } catch (e) {
      logger.error({ err: String(e) }, 'failed to record feedback');
    }
  });
}
