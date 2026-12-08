import type { ReviewFindingRow, ReviewRequestRow } from '../db/types.js';
import type { ReviewNotifier } from '../jobs/reviewService.js';
import type { EngineOutput } from '../review/engine.js';
import type { Logger } from '../util/logger.js';
import { escapeMrkdwn as esc } from '../util/text.js';
import { simpleMessage } from './blocks/messages.js';
import { buildResultMessages } from './blocks/result.js';
import type { Poster } from './poster.js';

export class SlackNotifier implements ReviewNotifier {
  constructor(
    private readonly poster: Poster,
    private readonly logger: Logger,
  ) {}

  async progress(req: ReviewRequestRow, stage: string) {
    if (!req.ack_message_ts) return;
    await this.poster.update(req.slack_channel_id, req.ack_message_ts, simpleMessage(`⏳ 審査中：${esc(stage)}…`));
  }

  async completed(req: ReviewRequestRow, output: EngineOutput, findings: ReviewFindingRow[]) {
    const messages = buildResultMessages(req, output, findings);
    let firstTs: string | undefined;
    for (const m of messages) {
      const ts = await this.poster.post(req.slack_channel_id, m, req.slack_thread_ts);
      firstTs ??= ts;
    }
    if (req.ack_message_ts) {
      await this.poster
        .update(req.slack_channel_id, req.ack_message_ts, simpleMessage('✅ 審査が完了しました。結果は下のメッセージをご確認ください。'))
        .catch((e) => this.logger.warn({ err: String(e) }, 'failed to update ack'));
    }
    return firstTs;
  }

  async failed(req: ReviewRequestRow, message: string) {
    const msg = simpleMessage(`❌ ${esc(message)}`);
    if (req.ack_message_ts) {
      await this.poster.update(req.slack_channel_id, req.ack_message_ts, msg);
    } else {
      await this.poster.post(req.slack_channel_id, msg, req.slack_thread_ts);
    }
  }
}
