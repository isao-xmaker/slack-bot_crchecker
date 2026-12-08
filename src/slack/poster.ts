import type { WebClient } from '@slack/web-api';
import type { SlackMessage } from './blocks/result.js';

/** Slack への投稿の抽象（テストではモックに差し替える） */
export interface Poster {
  post(channel: string, msg: SlackMessage, threadTs?: string): Promise<string | undefined>;
  update(channel: string, ts: string, msg: SlackMessage): Promise<void>;
  ephemeral(channel: string, user: string, text: string, threadTs?: string): Promise<void>;
}

export class WebClientPoster implements Poster {
  constructor(private readonly client: WebClient) {}

  async post(channel: string, msg: SlackMessage, threadTs?: string) {
    const res = await this.client.chat.postMessage({
      channel,
      text: msg.text,
      blocks: msg.blocks,
      ...(threadTs ? { thread_ts: threadTs } : {}),
      unfurl_links: false,
      unfurl_media: false,
    });
    return res.ts;
  }

  async update(channel: string, ts: string, msg: SlackMessage) {
    await this.client.chat.update({ channel, ts, text: msg.text, blocks: msg.blocks });
  }

  async ephemeral(channel: string, user: string, text: string, threadTs?: string) {
    await this.client.chat.postEphemeral({ channel, user, text, ...(threadTs ? { thread_ts: threadTs } : {}) });
  }
}
