import type { App } from '@slack/bolt';
import type { SlackFileMeta } from '../../ingest/fileValidation.js';
import type { Logger } from '../../util/logger.js';
import type { IntakeService } from '../intake.js';

export function registerMessageListener(app: App, intake: IntakeService, logger: Logger) {
  app.event('message', async ({ event, context, body }) => {
    // 通常投稿とファイル付き投稿のみ対象（編集・削除・Bot投稿・参加通知などは無視）
    if (event.subtype !== undefined && event.subtype !== 'file_share') return;
    if ('bot_id' in event && event.bot_id) return;
    if (!('user' in event) || !event.user) return;

    const files: SlackFileMeta[] = ('files' in event && Array.isArray(event.files) ? event.files : []).map((f) => ({
      id: f.id,
      name: f.name ?? undefined,
      mimetype: f.mimetype ?? undefined,
      filetype: f.filetype ?? undefined,
      size: f.size ?? undefined,
      url_private_download: f.url_private_download ?? undefined,
      url_private: f.url_private ?? undefined,
    }));

    try {
      await intake.handleMessage({
        teamId: 'team_id' in body && typeof body.team_id === 'string' ? body.team_id : null,
        channelId: event.channel,
        ts: event.ts,
        threadTs: 'thread_ts' in event && event.thread_ts ? event.thread_ts : null,
        userId: event.user,
        text: ('text' in event && event.text) || '',
        files,
        botUserId: context.botUserId ?? null,
      });
    } catch (e) {
      logger.error({ err: String(e), channel: event.channel, ts: event.ts }, 'failed to handle message');
    }
  });
}
