import { parseCategorySpec, parseProductSpec, stripSpecs, type Category } from '../knowledge/categories.js';
import { extractLpUrls, stripLinks } from '../lp/urls.js';
import { extractCopyText } from '../util/text.js';
import { BLOCK, FINDING_BLOCK_RE } from './blocks/result.js';
import type { SlackFileMeta } from './fileValidation.js';

/** スレッド内のメッセージ（conversations.replies から必要な分だけ） */
export interface ThreadMessage {
  ts: string;
  user?: string | undefined;
  botId?: string | undefined;
  text: string;
  files: SlackFileMeta[];
  blocks?: unknown[] | undefined;
}

export interface BotIdentity {
  userId: string | null;
  botId: string | null;
}

export const REREVIEW_WORDS = ['再審査', '再チェック', '修正版'];

export function isOurs(m: Pick<ThreadMessage, 'user' | 'botId'>, bot: BotIdentity): boolean {
  return (!!bot.botId && m.botId === bot.botId) || (!!bot.userId && m.user === bot.userId);
}

export interface ThreadState {
  /** この Bot がスレッドに投稿しているか（＝審査依頼のスレッドか） */
  hasBotActivity: boolean;
  /** これまでに返した審査結果の回数 */
  rounds: number;
  /** 直近の審査結果（再審査で AI に渡す） */
  previous: { text: string; findingCount: number } | null;
}

/**
 * スレッドを読み、Bot の直近の審査結果を取り出す。
 * DB を持たないので、Bot が投稿した結果メッセージ（block_id が rv_ で始まるもの）を前回結果として使う。
 */
export function analyzeThread(messages: ThreadMessage[], bot: BotIdentity): ThreadState {
  const ours = messages.filter((m) => isOurs(m, bot));
  const heads = ours.filter((m) => blockIds(m).includes(BLOCK.head));
  if (heads.length === 0) return { hasBotActivity: ours.length > 0, rounds: 0, previous: null };

  const latest = heads[heads.length - 1]!;
  const round = ours.filter((m) => Number(m.ts) >= Number(latest.ts) && blockIds(m).some((id) => id.startsWith('rv_')));
  let findingCount = 0;
  for (const m of round) {
    for (const id of blockIds(m)) {
      const seq = FINDING_BLOCK_RE.exec(id);
      if (seq) findingCount = Math.max(findingCount, Number(seq[1]));
    }
  }
  const text = round.map((m) => blocksToText(m.blocks ?? [])).join('\n\n');
  return { hasBotActivity: true, rounds: heads.length, previous: { text, findingCount } };
}

export interface Material {
  files: SlackFileMeta[];
  copy: string | null;
  /** 本文に書かれた LP の URL */
  lpUrls: string[];
  categorySpec: Category | 'invalid' | null;
  /** 認識できなかった区分の値（「区分：○○」の ○○） */
  invalidCategoryValue: string | null;
  productSpec: string | null;
}

/**
 * 審査する素材と指定を決める。
 * - 画像：最新の投稿に画像があればそれ、なければスレッド内で最後に画像を投稿したもの（コピーだけ直した再審査）
 * - コピー：最新の投稿にコピーがあればそれ、なければスレッド内で最後にコピーを書いたもの
 * - LP：最新の投稿に URL があればそれ、なければスレッド内で最後に URL を書いたもの
 * - 区分・商品：スレッド内で最後に指定されたもの
 */
export function resolveMaterial(userMessages: ThreadMessage[], triggerWords: string[], botUserId: string | null): Material {
  const sorted = [...userMessages].sort((a, b) => Number(a.ts) - Number(b.ts));
  const copyOf = (m: ThreadMessage) => {
    const withoutMention = botUserId ? m.text.split(`<@${botUserId}>`).join('') : m.text;
    const c = extractCopyText(stripLinks(stripSpecs(withoutMention)), [...triggerWords, ...REREVIEW_WORDS]);
    return c.length > 0 ? c : null;
  };
  const latestWith = <T>(pick: (m: ThreadMessage) => T | null): T | null => {
    for (let i = sorted.length - 1; i >= 0; i--) {
      const v = pick(sorted[i]!);
      if (v !== null) return v;
    }
    return null;
  };

  const categoryMsg = latestWith((m) => (parseCategorySpec(m.text) !== null ? m : null));
  const categorySpec = categoryMsg ? parseCategorySpec(categoryMsg.text) : null;
  const invalidCategoryValue =
    categorySpec === 'invalid' ? (/(?:商材)?区分\s*[:：]\s*([^\s、,，。\n]+)/.exec(categoryMsg!.text)?.[1] ?? null) : null;

  return {
    files: latestWith((m) => (m.files.length > 0 ? m.files : null)) ?? [],
    copy: latestWith(copyOf),
    lpUrls: latestWith((m) => {
      const urls = extractLpUrls(m.text);
      return urls.length > 0 ? urls : null;
    }) ?? [],
    categorySpec,
    invalidCategoryValue,
    productSpec: latestWith((m) => parseProductSpec(m.text)),
  };
}

function blockIds(m: ThreadMessage): string[] {
  return (m.blocks ?? []).flatMap((b) => {
    const id = (b as { block_id?: unknown }).block_id;
    return typeof id === 'string' ? [id] : [];
  });
}

/** Block Kit の表示内容をテキストに戻す（前回結果を AI に渡すため） */
export function blocksToText(blocks: unknown[]): string {
  const lines: string[] = [];
  for (const raw of blocks) {
    const b = raw as { type?: string; text?: { text?: string }; elements?: { text?: string }[] };
    if ((b.type === 'header' || b.type === 'section') && b.text?.text) lines.push(b.text.text);
    if (b.type === 'context') for (const e of b.elements ?? []) if (e.text) lines.push(e.text);
  }
  return lines.join('\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
