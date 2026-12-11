import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SlackMessage } from '../slack/blocks/result.js';

/**
 * review: AI 審査が有効（EXTERNAL_AI_SENDING_APPROVED=true）、video / lp / transcription: 動画・LP・ナレーションの審査が有効、
 * report: 審査レポート（PDF）の添付が有効（REPORT_PDF=true かつ Chromium が起動できる）
 */
export type Feature = 'review' | 'video' | 'lp' | 'transcription' | 'report';
const FEATURES: readonly Feature[] = ['review', 'video', 'lp', 'transcription', 'report'];

/** お知らせに付ける使い方ガイドのリンク（公開リポジトリ） */
export const USAGE_URL = 'https://github.com/isao-xmaker/slack-bot_crchecker/blob/claude/great-clarke-7pcwi2/docs/usage.md';

export interface ReleaseNote {
  /** ファイル名から .md を除いたもの（例: 2026-12-09-video-lp）。投稿済みかどうかの判定に使う */
  id: string;
  date: string;
  title: string;
  body: string;
  /** この機能が有効な環境でだけ投稿する */
  requires: Feature[];
}

const FILE_RE = /^(\d{4}-\d{2}-\d{2})-[a-z0-9-]+\.md$/;

/** release-notes/ のお知らせを日付の古い順に読む（README.md など形式に合わないファイルは無視） */
export function loadReleaseNotes(dir: string): ReleaseNote[] {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  return files
    .filter((f) => FILE_RE.test(f))
    .sort()
    .map((f) => parseReleaseNote(f.replace(/\.md$/, ''), FILE_RE.exec(f)![1]!, readFileSync(join(dir, f), 'utf8')));
}

export function parseReleaseNote(id: string, date: string, raw: string): ReleaseNote {
  let text = raw.replace(/\r\n/g, '\n');
  let requires: Feature[] = [];
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (fm) {
    text = text.slice(fm[0].length);
    const req = /^requires:\s*(.*)$/m.exec(fm[1]!);
    if (req) {
      const names = req[1]!.split(',').map((s) => s.trim()).filter(Boolean);
      const unknown = names.filter((n) => !(FEATURES as readonly string[]).includes(n));
      if (unknown.length > 0) throw new Error(`release-notes/${id}.md: requires に不明な機能があります（${unknown.join(', ')}）。使えるのは ${FEATURES.join(', ')}`);
      requires = names as Feature[];
    }
  }
  const lines = text.trim().split('\n');
  const head = /^#\s+(.+)$/.exec(lines[0] ?? '');
  if (!head) throw new Error(`release-notes/${id}.md: 1行目に「# 見出し」を書いてください`);
  return { id, date, title: head[1]!.trim(), body: lines.slice(1).join('\n').trim(), requires };
}

/** お知らせの目印（Bot が投稿したメッセージの block_id）。チャンネルの履歴にこれがあれば投稿済み */
export const announcementBlockId = (id: string) => `upd_${id}`.slice(0, 255);

/** お知らせの Slack メッセージ（Block Kit の上限 50ブロック・1ブロック 3000文字を守る） */
export function announcementMessage(note: ReleaseNote, usageUrl: string | null): SlackMessage {
  const paragraphs = note.body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  for (const p of paragraphs) {
    for (let i = 0; i < p.length; i += 2900) chunks.push(p.slice(i, i + 2900));
  }
  const blocks: unknown[] = [
    { type: 'header', block_id: announcementBlockId(note.id), text: { type: 'plain_text', text: note.title.slice(0, 150), emoji: true } },
    ...chunks.slice(0, 46).map((t) => ({ type: 'section', text: { type: 'mrkdwn', text: t } })),
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `📢 薬事・景表チェック Bot のお知らせ（${note.date}）${usageUrl ? `｜<${usageUrl}|使い方ガイド>` : ''}｜AI の結果は一次審査です。最終判断は担当者が行ってください`,
        },
      ],
    },
  ];
  return { text: `📢 ${note.title}`, blocks: blocks as SlackMessage['blocks'] };
}
