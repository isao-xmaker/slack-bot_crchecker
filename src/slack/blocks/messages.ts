import { CATEGORY_EXAMPLES } from '../../knowledge/categories.js';
import { escapeMrkdwn as esc } from '../../util/text.js';
import type { SlackMessage } from './result.js';

export function simpleMessage(text: string): SlackMessage {
  return { text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] };
}

export interface MaterialCounts {
  images: number;
  videos: number;
  lps: number;
}

export function ackMessage(p: {
  revisionNo: number;
  target: string;
  counts: MaterialCounts;
  hasCopy: boolean;
  /** 条件についての注意（商品が見つからない等） */
  notes: string[];
  failures: string[];
  stage: string;
}): SlackMessage {
  const title = p.revisionNo > 1 ? `🔁 修正版（第${p.revisionNo}版）の再審査を受け付けました` : '🔎 審査を受け付けました';
  const lines = [
    `*${title}*`,
    p.target,
    [
      `画像 ${p.counts.images}枚`,
      ...(p.counts.videos > 0 ? [`動画 ${p.counts.videos}本`] : []),
      ...(p.counts.lps > 0 ? [`LP ${p.counts.lps}件`] : []),
      `コピー ${p.hasCopy ? 'あり' : 'なし'}`,
      `状況：${esc(p.stage)}`,
    ].join('｜'),
    ...p.notes.map((n) => `⚠️ ${esc(n)}`),
    ...(p.failures.length > 0 ? ['*取り込めなかったファイル*', ...p.failures.map((f) => `• ${esc(f)}`)] : []),
  ];
  return simpleMessage(lines.join('\n'));
}

export function askCategoryMessage(invalidValue: string | null): SlackMessage {
  return simpleMessage(
    [
      invalidValue ? `⚠️ 「${esc(invalidValue)}」は商材区分として認識できませんでした。` : '*商材区分が分からないため、審査を保留しています*',
      '商材区分によって適用される基準が変わるため、推測では審査しません。このスレッドに次のように返信してください。',
      '> 区分：化粧品',
      `区分の例：${CATEGORY_EXAMPLES}`,
      '区分が不明なまま審査する場合は `区分：不明` と返信してください（区分で結論が変わる論点は「判定保留」になります）。',
    ].join('\n'),
  );
}

export const BLOCKED_MESSAGE =
  '⛔ 外部AIサービスへの素材送信が、まだ社内規程・契約上の確認済みとして設定されていないため、審査を実行できません。管理者に `EXTERNAL_AI_SENDING_APPROVED` の設定を確認してください。';

export const HELP_TEXT = [
  '*薬事・景表チェック Bot の使い方*',
  '• 画像・動画とコピーを投稿し「薬事チェックお願いします」と書く（または Bot をメンション）',
  '• LP は URL を本文に貼る（例：薬事チェックお願いします https://example.com/lp）',
  '• 商材区分・商品を指定する場合は、本文に `区分：化粧品` `商品：○○` のように書く（チャンネルに既定値があれば省略可）',
  '• 結果スレッドに修正版の画像やコピーを投稿 → 前回の指摘を踏まえて再審査',
  '• 指摘ごとの「…」メニューから 妥当／過剰判定／修正案を採用 を記録できます（精度改善に使います）',
  'AIの審査は一次審査・判断補助です。最終判断は権限を持つ担当者が行ってください。',
].join('\n');
