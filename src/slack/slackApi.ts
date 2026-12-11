import type { WebClient } from '@slack/web-api';
import type { SlackFileMeta } from './fileValidation.js';
import type { SlackApi, UploadFile } from './handler.js';
import type { SlackMessage } from './blocks/result.js';
import type { ThreadMessage } from './thread.js';

/** SlackApi の本番実装（Bolt の app.client を使う） */
export class WebClientSlackApi implements SlackApi {
  constructor(private readonly client: WebClient) {}

  async replies(channel: string, threadTs: string): Promise<ThreadMessage[]> {
    const out: ThreadMessage[] = [];
    let cursor: string | undefined;
    // 長いスレッドでも前回結果を拾えるよう、ページをたどる（上限を設けて暴走を防ぐ）
    for (let page = 0; page < 10; page++) {
      const res = await this.client.conversations.replies({ channel, ts: threadTs, limit: 200, ...(cursor ? { cursor } : {}) });
      for (const m of res.messages ?? []) {
        if (!m.ts) continue;
        out.push({
          ts: m.ts,
          user: m.user,
          botId: m.bot_id,
          text: m.text ?? '',
          files: (m.files ?? []).map(toFileMeta),
          blocks: m.blocks as unknown[] | undefined,
        });
      }
      cursor = res.response_metadata?.next_cursor || undefined;
      if (!res.has_more || !cursor) break;
    }
    return out;
  }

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

  async uploadFile(channel: string, threadTs: string, file: UploadFile) {
    await this.client.filesUploadV2({ channel_id: channel, thread_ts: threadTs, file: file.bytes, filename: file.filename, title: file.title });
  }

  /** Bot が参加しているチャンネル（お知らせの投稿先）。channels:read / groups:read がなければ null */
  async memberChannels(): Promise<string[] | null> {
    const out: string[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < 20; page++) {
        const res = await this.client.users.conversations({
          types: 'public_channel,private_channel',
          exclude_archived: true,
          limit: 200,
          ...(cursor ? { cursor } : {}),
        });
        for (const c of res.channels ?? []) if (c.id) out.push(c.id);
        cursor = res.response_metadata?.next_cursor || undefined;
        if (!cursor) break;
      }
    } catch (e) {
      if ((e as { data?: { error?: string } }).data?.error === 'missing_scope') return null;
      throw e;
    }
    return out;
  }

  /** チャンネルの直近の投稿に含まれる block_id（お知らせを投稿済みか調べる） */
  async recentBlockIds(channel: string): Promise<string[]> {
    const res = await this.client.conversations.history({ channel, limit: 200 });
    return (res.messages ?? []).flatMap((m) => (m.blocks ?? []).flatMap((b) => (b.block_id ? [b.block_id] : [])));
  }
}

export function toFileMeta(f: {
  id?: string | undefined;
  name?: string | null | undefined;
  mimetype?: string | null | undefined;
  filetype?: string | null | undefined;
  size?: number | null | undefined;
  url_private_download?: string | null | undefined;
  url_private?: string | null | undefined;
}): SlackFileMeta {
  return {
    id: f.id ?? '',
    name: f.name ?? undefined,
    mimetype: f.mimetype ?? undefined,
    filetype: f.filetype ?? undefined,
    size: f.size ?? undefined,
    url_private_download: f.url_private_download ?? undefined,
    url_private: f.url_private ?? undefined,
  };
}
