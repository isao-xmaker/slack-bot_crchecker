import type { SlackMessage } from '../slack/blocks/result.js';
import type { Logger } from '../util/logger.js';
import { announcementBlockId, announcementMessage, type Feature, type ReleaseNote } from './releaseNotes.js';

/** お知らせに使う Slack の操作（テストではモックに差し替える） */
export interface AnnounceSlackApi {
  /** Bot が参加しているチャンネル。権限（channels:read / groups:read）がなければ null */
  memberChannels(): Promise<string[] | null>;
  /** チャンネルの直近の投稿に含まれる block_id */
  recentBlockIds(channel: string): Promise<string[]>;
  post(channel: string, msg: SlackMessage): Promise<string | undefined>;
}

export interface AnnounceOptions {
  notes: ReleaseNote[];
  /** この環境で有効な機能（requires を満たさないお知らせは投稿しない） */
  features: Record<Feature, boolean>;
  maxAgeDays: number;
  /** 参加チャンネルを取得できないとき（権限がないとき）に使う投稿先 */
  fallbackChannels: string[];
  usageUrl: string | null;
  dryRun?: boolean;
  now?: Date;
}

export interface AnnounceResult {
  channels: string[];
  /** 参加チャンネルの一覧を取得できたか（false なら fallbackChannels を使った） */
  listedMembership: boolean;
  posted: { note: string; channel: string }[];
  alreadyPosted: { note: string; channel: string }[];
  skipped: { note: string; reason: string }[];
  failed: { note: string; channel: string; error: string }[];
}

/**
 * release-notes/ のお知らせを、Bot が参加しているチャンネルに 1 回ずつ投稿する。
 * 投稿済みかどうかはチャンネルの直近の投稿（block_id）で判定するので、状態を保存しなくてよい。
 */
export async function announce(slack: AnnounceSlackApi, opts: AnnounceOptions, logger: Logger): Promise<AnnounceResult> {
  const now = opts.now ?? new Date();
  const result: AnnounceResult = { channels: [], listedMembership: true, posted: [], alreadyPosted: [], skipped: [], failed: [] };

  const due = opts.notes.filter((n) => {
    const ageDays = (now.getTime() - Date.parse(`${n.date}T00:00:00+09:00`)) / 86_400_000;
    if (ageDays > opts.maxAgeDays) {
      result.skipped.push({ note: n.id, reason: `${opts.maxAgeDays}日より前のお知らせ` });
      return false;
    }
    if (ageDays < -1) {
      result.skipped.push({ note: n.id, reason: '日付が未来' });
      return false;
    }
    const off = n.requires.filter((f) => !opts.features[f]);
    if (off.length > 0) {
      result.skipped.push({ note: n.id, reason: `この環境で無効な機能（${off.join(', ')}）` });
      return false;
    }
    return true;
  });
  if (due.length === 0) return result;

  const members = await slack.memberChannels();
  result.listedMembership = members !== null;
  result.channels = members ?? [...new Set(opts.fallbackChannels)];
  if (members === null) {
    logger.warn('参加チャンネルの一覧を取得する権限（channels:read / groups:read）がないため、SLACK_REVIEW_CHANNEL_IDS と channels.yml のチャンネルにお知らせします');
  }

  for (const channel of result.channels) {
    let existing: Set<string>;
    try {
      existing = new Set(await slack.recentBlockIds(channel));
    } catch (e) {
      for (const n of due) result.failed.push({ note: n.id, channel, error: errorCode(e) });
      continue;
    }
    for (const note of due) {
      if (existing.has(announcementBlockId(note.id))) {
        result.alreadyPosted.push({ note: note.id, channel });
        continue;
      }
      if (opts.dryRun) {
        result.posted.push({ note: note.id, channel });
        continue;
      }
      try {
        await slack.post(channel, announcementMessage(note, opts.usageUrl));
        result.posted.push({ note: note.id, channel });
      } catch (e) {
        result.failed.push({ note: note.id, channel, error: errorCode(e) });
      }
    }
  }
  return result;
}

function errorCode(e: unknown): string {
  const code = (e as { data?: { error?: string } })?.data?.error;
  return code ?? (e instanceof Error ? e.message : String(e));
}
