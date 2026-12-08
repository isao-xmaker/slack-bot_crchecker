import type { KnownBlock } from '@slack/types';
import type { KnowledgeContext } from '../../review/types.js';
import { escapeMrkdwn as esc } from '../../util/text.js';
import { IDS } from '../ids.js';
import type { SlackMessage } from './result.js';

export function describeTarget(k: Pick<KnowledgeContext, 'client' | 'product' | 'category'>, media: string | null): string {
  return [
    `クライアント：${k.client ? esc(k.client.name) : '未指定'}`,
    `商品：${k.product ? esc(k.product.name) : '未指定'}`,
    `商材区分：${k.category ? esc(k.category.name) : '未指定'}`,
    `媒体：${media ? esc(media) : '未指定'}`,
  ].join('｜');
}

export function ackMessage(params: {
  target: string;
  imageCount: number;
  hasCopy: boolean;
  revisionNo: number;
  failures: string[];
  stage: string;
}): SlackMessage {
  const title = params.revisionNo > 1 ? `🔁 修正版（第${params.revisionNo}版）の再審査を受け付けました` : '🔎 審査を受け付けました';
  const blocks: KnownBlock[] = [
    { type: 'section', text: { type: 'mrkdwn', text: `*${title}*\n${params.target}` } },
    {
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `画像 ${params.imageCount}枚｜コピー ${params.hasCopy ? 'あり' : 'なし'}｜状況：${esc(params.stage)}` },
      ],
    },
  ];
  if (params.failures.length > 0) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*取り込めなかったファイル*\n${params.failures.map((f) => `• ${esc(f)}`).join('\n')}` },
    });
  }
  return { text: title, blocks };
}

export function needsInfoMessage(requestId: string, missing: string[]): SlackMessage {
  return {
    text: '審査に必要な情報が不足しています',
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*審査に必要な情報が不足しています*\n${missing.map((m) => `• ${esc(m)}`).join('\n')}\n商材区分によって適用される基準が変わるため、推測では審査しません。`,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            style: 'primary',
            action_id: IDS.openRequestModal,
            text: { type: 'plain_text', text: '情報を入力して審査' },
            value: requestId,
          },
          {
            type: 'button',
            action_id: IDS.proceedWithoutCategory,
            text: { type: 'plain_text', text: '不明のまま審査（判定保留あり）' },
            value: requestId,
          },
        ],
      },
    ],
  };
}

export function simpleMessage(text: string): SlackMessage {
  return { text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] };
}
