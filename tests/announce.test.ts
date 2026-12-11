import { describe, expect, it } from 'vitest';
import { announce, type AnnounceSlackApi } from '../src/announce/announcer.js';
import { announcementBlockId, announcementMessage, loadReleaseNotes, parseReleaseNote, type ReleaseNote } from '../src/announce/releaseNotes.js';
import type { SlackMessage } from '../src/slack/blocks/result.js';
import { silentLogger } from './helpers/fixtures.js';

const note = (o: Partial<ReleaseNote> = {}): ReleaseNote => ({ id: '2026-12-09-video-lp', date: '2026-12-09', title: '動画と LP に対応', body: '本文1\n\n本文2', requires: [], ...o });
const ALL_ON = { review: true, video: true, lp: true, transcription: true, report: true };
const NOW = new Date('2026-12-10T03:00:00Z');

class FakeAnnounceSlack implements AnnounceSlackApi {
  posts: { channel: string; msg: SlackMessage }[] = [];
  constructor(
    private readonly members: string[] | null,
    private readonly history: Record<string, string[]> = {},
    private readonly failing: Record<string, string> = {},
  ) {}
  async memberChannels() {
    return this.members;
  }
  async recentBlockIds(channel: string) {
    if (this.failing[channel]) throw Object.assign(new Error('slack error'), { data: { error: this.failing[channel] } });
    return [...(this.history[channel] ?? []), ...this.posts.filter((p) => p.channel === channel).flatMap((p) => p.msg.blocks.map((b) => b.block_id ?? ''))];
  }
  async post(channel: string, msg: SlackMessage) {
    this.posts.push({ channel, msg });
    return '1.0';
  }
}

const run = (slack: AnnounceSlackApi, o: Partial<Parameters<typeof announce>[1]> = {}) =>
  announce(slack, { notes: [note()], features: ALL_ON, maxAgeDays: 14, fallbackChannels: [], usageUrl: 'https://example.com/usage', now: NOW, ...o }, silentLogger);

describe('お知らせの投稿', () => {
  it('Bot が参加しているチャンネルすべてに投稿し、2回目（再起動・別環境）は投稿しない', async () => {
    const slack = new FakeAnnounceSlack(['C1', 'C2']);
    const first = await run(slack);
    expect(first.posted).toEqual([
      { note: '2026-12-09-video-lp', channel: 'C1' },
      { note: '2026-12-09-video-lp', channel: 'C2' },
    ]);
    const second = await run(slack);
    expect(second.posted).toEqual([]);
    expect(second.alreadyPosted).toHaveLength(2);
    expect(slack.posts).toHaveLength(2);
  });

  it('古いお知らせ・この環境で無効な機能のお知らせは投稿しない', async () => {
    const slack = new FakeAnnounceSlack(['C1']);
    const r = await run(slack, {
      notes: [note({ id: '2026-10-01-old', date: '2026-10-01' }), note({ id: '2026-12-09-lp', requires: ['review', 'lp'] })],
      features: { ...ALL_ON, review: false },
    });
    expect(slack.posts).toEqual([]);
    expect(r.skipped.map((s) => s.reason)).toEqual(['14日より前のお知らせ', 'この環境で無効な機能（review）']);
  });

  it('参加チャンネルを調べる権限がなければ、設定にあるチャンネルに投稿する。参加していないチャンネルは失敗として記録する', async () => {
    const slack = new FakeAnnounceSlack(null, {}, { C9: 'not_in_channel' });
    const r = await run(slack, { fallbackChannels: ['C1', 'C9', 'C1'] });
    expect(r.listedMembership).toBe(false);
    expect(r.posted.map((p) => p.channel)).toEqual(['C1']);
    expect(r.failed).toEqual([{ note: '2026-12-09-video-lp', channel: 'C9', error: 'not_in_channel' }]);
  });

  it('dry-run では投稿しない', async () => {
    const slack = new FakeAnnounceSlack(['C1']);
    const r = await run(slack, { dryRun: true });
    expect(r.posted).toHaveLength(1);
    expect(slack.posts).toEqual([]);
  });

  it('お知らせがなければ Slack に問い合わせない', async () => {
    const slack = new FakeAnnounceSlack(['C1']);
    const r = await run(slack, { notes: [] });
    expect(r.channels).toEqual([]);
  });
});

describe('お知らせの書式', () => {
  it('見出し・段落・目印の block_id・使い方のリンクを付ける', () => {
    const m = announcementMessage(note(), 'https://example.com/usage');
    expect(m.blocks[0]).toMatchObject({ type: 'header', block_id: announcementBlockId('2026-12-09-video-lp') });
    expect(m.blocks.filter((b) => b.type === 'section')).toHaveLength(2);
    expect(JSON.stringify(m.blocks.at(-1))).toContain('<https://example.com/usage|使い方ガイド>');
    expect(m.text).toContain('動画と LP に対応');
  });

  it('長い本文でも Block Kit の上限（1ブロック 3000文字・50ブロック）を超えない', () => {
    const m = announcementMessage(note({ body: Array.from({ length: 80 }, () => 'あ'.repeat(4000)).join('\n\n') }), null);
    expect(m.blocks.length).toBeLessThanOrEqual(50);
    for (const b of m.blocks) if (b.type === 'section') expect((b.text as { text: string }).text.length).toBeLessThanOrEqual(3000);
  });

  it('先頭の設定（requires）と見出しを読む。誤りは分かるように知らせる', () => {
    expect(parseReleaseNote('x', '2026-12-09', '---\nrequires: video, lp\n---\n# 見出し\n\n本文')).toMatchObject({ title: '見出し', body: '本文', requires: ['video', 'lp'] });
    expect(() => parseReleaseNote('x', '2026-12-09', '---\nrequires: pdf\n---\n# 見出し')).toThrow('不明な機能');
    expect(() => parseReleaseNote('x', '2026-12-09', '本文だけ')).toThrow('見出し');
  });

  it('リポジトリのお知らせがすべて読める', () => {
    const notes = loadReleaseNotes('release-notes');
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) expect(announcementMessage(n, null).blocks.length).toBeLessThanOrEqual(50);
  });
});
