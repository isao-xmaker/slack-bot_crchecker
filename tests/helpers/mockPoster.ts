import type { SlackMessage } from '../../src/slack/blocks/result.js';
import type { Poster } from '../../src/slack/poster.js';

export class MockPoster implements Poster {
  posts: { channel: string; msg: SlackMessage; threadTs?: string | undefined; ts: string }[] = [];
  updates: { channel: string; ts: string; msg: SlackMessage }[] = [];
  ephemerals: { channel: string; user: string; text: string }[] = [];
  private n = 0;

  async post(channel: string, msg: SlackMessage, threadTs?: string) {
    const ts = `1700000000.${String(++this.n).padStart(6, '0')}`;
    this.posts.push({ channel, msg, threadTs, ts });
    return ts;
  }
  async update(channel: string, ts: string, msg: SlackMessage) {
    this.updates.push({ channel, ts, msg });
  }
  async ephemeral(channel: string, user: string, text: string) {
    this.ephemerals.push({ channel, user, text });
  }
  allText(): string {
    return JSON.stringify([...this.posts.map((p) => p.msg), ...this.updates.map((u) => u.msg)]);
  }
}
