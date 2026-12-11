import type { IncomingMessage, SlackApi, UploadFile } from '../../src/slack/handler.js';
import type { SlackMessage } from '../../src/slack/blocks/result.js';
import type { SlackFileMeta } from '../../src/slack/fileValidation.js';
import type { ThreadMessage } from '../../src/slack/thread.js';

export const BOT = { userId: 'UBOT', botId: 'BBOT' };

/** スレッドを再現する Slack のモック。Bot の投稿も保存し、replies で返す */
export class FakeSlack implements SlackApi {
  threads = new Map<string, ThreadMessage[]>();
  posts: { channel: string; threadTs: string | undefined; msg: SlackMessage }[] = [];
  updates: { ts: string; msg: SlackMessage }[] = [];
  ephemerals: string[] = [];
  uploads: { channel: string; threadTs: string; file: UploadFile }[] = [];
  /** uploadFile で投げるエラー（権限不足の再現など） */
  uploadError: unknown = null;
  repliesCalls = 0;
  private clock = 1000;

  nextTs(): string {
    return `${++this.clock}.000100`;
  }

  async replies(_channel: string, threadTs: string) {
    this.repliesCalls += 1;
    return [...(this.threads.get(threadTs) ?? [])];
  }

  async post(channel: string, msg: SlackMessage, threadTs?: string) {
    const ts = this.nextTs();
    this.posts.push({ channel, threadTs, msg });
    const root = threadTs ?? ts;
    this.threads.set(root, [...(this.threads.get(root) ?? []), { ts, user: BOT.userId, botId: BOT.botId, text: msg.text, files: [], blocks: msg.blocks }]);
    return ts;
  }

  async update(_channel: string, ts: string, msg: SlackMessage) {
    this.updates.push({ ts, msg });
    for (const list of this.threads.values()) {
      const m = list.find((x) => x.ts === ts);
      if (m) Object.assign(m, { text: msg.text, blocks: msg.blocks });
    }
  }

  async ephemeral(_channel: string, _user: string, text: string) {
    this.ephemerals.push(text);
  }

  async uploadFile(channel: string, threadTs: string, file: UploadFile) {
    if (this.uploadError) throw this.uploadError;
    this.uploads.push({ channel, threadTs, file });
  }

  /** 利用者の投稿をスレッドに記録し、ハンドラーに渡すイベントを返す */
  userMessage(o: { channelId?: string; text: string; files?: SlackFileMeta[]; threadTs?: string; userId?: string }): IncomingMessage {
    const ts = this.nextTs();
    const root = o.threadTs ?? ts;
    const files = o.files ?? [];
    this.threads.set(root, [...(this.threads.get(root) ?? []), { ts, user: o.userId ?? 'U1', text: o.text, files }]);
    return {
      channelId: o.channelId ?? 'C0123456789',
      ts,
      threadTs: o.threadTs ?? null,
      userId: o.userId ?? 'U1',
      text: o.text,
      files,
      botUserId: BOT.userId,
      botId: BOT.botId,
    };
  }

  /** スレッドに投稿されたテキスト（ack の更新後の内容を含む） */
  threadText(root: string): string {
    return (this.threads.get(root) ?? []).map((m) => m.text + JSON.stringify(m.blocks ?? [])).join('\n');
  }
}
