import type { JsonlWriter } from '../util/jsonl.js';
import { VERDICT_LABEL, type Verdict } from './blocks/labels.js';
import { BLOCK } from './blocks/result.js';
import { blocksToText } from './thread.js';

export interface FeedbackAction {
  /** overflow の選択値（`${verdict}|${seq}`） */
  value: string;
  userId: string;
  channelId: string | null;
  messageTs: string | null;
  threadTs: string | null;
  /** 押されたメッセージのブロック（指摘本文をログに残すため） */
  blocks: unknown[];
}

/**
 * 指摘へのフィードバック（妥当／過剰判定／修正案を採用）を data/feedback.jsonl に記録する。
 * DB を持たないので、指摘の本文もメッセージのブロックから取り出して一緒に残す（後で精度評価・ルール追加に使う）。
 * 戻り値は本人にだけ見せる確認メッセージ（記録しなかった場合は null）。
 */
export async function recordFeedback(a: FeedbackAction, log: Pick<JsonlWriter, 'append'>): Promise<string | null> {
  const [verdict, seqText] = a.value.split('|');
  const seq = Number(seqText);
  if (!verdict || !Object.hasOwn(VERDICT_LABEL, verdict) || !Number.isInteger(seq) || seq < 1) return null;

  const block = a.blocks.find((b) => (b as { block_id?: unknown }).block_id === BLOCK.finding(seq));
  const head = a.blocks.find((b) => (b as { block_id?: unknown }).block_id === BLOCK.head);
  await log.append({
    verdict,
    seq,
    user: a.userId,
    channel: a.channelId,
    thread_ts: a.threadTs,
    message_ts: a.messageTs,
    finding: block ? blocksToText([block]) : null,
    result_head: head ? blocksToText([head]) : null,
  });
  return `指摘#${seq} を「${VERDICT_LABEL[verdict as Verdict]}」として記録しました。ありがとうございます。`;
}
