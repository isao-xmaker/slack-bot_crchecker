import type { KnownBlock } from '@slack/types';
import type { ReviewOutput } from '../../review/reviewer.js';
import type { ReviewFinding } from '../../review/schema.js';
import { escapeMrkdwn as esc, truncate } from '../../util/text.js';
import { DISCLAIMER, HANDLING_LABEL, ISSUE_TYPE_LABEL, LAYER_LABEL, RESOLUTION_LABEL, REWRITE_LABEL, RISK_LABEL, VERDICT_LABEL } from './labels.js';

export interface SlackMessage {
  text: string;
  blocks: KnownBlock[];
}

/**
 * 結果メッセージの block_id。再審査時に Bot が自分の前回結果をスレッドから読み返すための目印
 * （DB を持たないため、Slack のメッセージそのものを前回結果の記録として使う）。
 */
export const BLOCK = {
  head: 'rv_head',
  section: (name: string) => `rv_s_${name}`,
  finding: (seq: number) => `rv_f_${seq}`,
} as const;
export const FINDING_BLOCK_RE = /^rv_f_(\d+)$/;
export const FEEDBACK_ACTION = 'finding_feedback';

/** 1メッセージに載せる指摘数（Block Kit は 1 メッセージ 50 ブロックまで） */
const FINDINGS_PER_MESSAGE = 12;

export interface ResultMeta {
  revisionNo: number;
  /** 例: クライアント：A社｜商品：…｜商材区分：化粧品｜媒体：Meta */
  target: string;
}

/**
 * 審査結果を Slack メッセージ群に変換する。
 * 1通目: 総合リスク・総評・全体印象・（再審査時）解消状況・クライアントに判断を委ねる点・不足情報・指摘一覧
 * 2通目以降: 指摘の詳細（各指摘にフィードバックメニュー付き）
 */
export function buildResultMessages(out: ReviewOutput, meta: ResultMeta): SlackMessage[] {
  const r = out.result;
  const risk = RISK_LABEL[r.overall_risk];
  const isRereview = meta.revisionNo > 1;
  const findings = r.findings.map((f, i) => ({ ...f, seq: i + 1 }));
  const counts = { high: 0, caution: 0, low: 0, pending: 0 };
  const byHandling = { revise: 0, client_decision: 0, reference: 0 };
  for (const f of findings) {
    counts[f.risk] += 1;
    byHandling[f.handling] += 1;
  }
  const riskCounts = (['high', 'caution', 'low', 'pending'] as const)
    .filter((k) => k !== 'pending' || counts.pending > 0)
    .map((k) => `${RISK_LABEL[k].emoji}${RISK_LABEL[k].short} ${counts[k]}`)
    .join('・');
  const handlingCounts = (['revise', 'client_decision', 'reference'] as const)
    .map((k) => `${HANDLING_LABEL[k].emoji}${HANDLING_LABEL[k].label} ${byHandling[k]}`)
    .join('・');

  const head: KnownBlock[] = [
    {
      type: 'header',
      block_id: BLOCK.head,
      text: { type: 'plain_text', text: `${risk.emoji} 総合：${risk.label}${isRereview ? `（再審査 第${meta.revisionNo}版）` : ''}` },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `指摘 ${findings.length}件（${riskCounts}）｜${handlingCounts}｜人による確認：${r.requires_human_review ? '*必要*' : '任意'}\n${meta.target}`,
        },
      ],
    },
    { type: 'section', block_id: BLOCK.section('summary'), text: { type: 'mrkdwn', text: truncate(`*総評*\n${esc(r.summary)}`) } },
    {
      type: 'section',
      block_id: BLOCK.section('impression'),
      text: { type: 'mrkdwn', text: truncate(`*広告全体から受ける印象*\n${esc(r.overall_impression)}`) },
    },
  ];

  if (isRereview) {
    const prevLines = r.previous_findings_status.map((p) => `• 前回${p.ref} ${RESOLUTION_LABEL[p.status] ?? p.status}：${esc(p.note)}`);
    head.push({
      type: 'section',
      block_id: BLOCK.section('revision'),
      text: {
        type: 'mrkdwn',
        text: truncate(`*前回指摘の解消状況*\n${r.revision_summary ? `${esc(r.revision_summary)}\n` : ''}${prevLines.join('\n') || '（前回指摘なし）'}`),
      },
    });
  }

  const forClient = findings.filter((f) => f.handling === 'client_decision' && f.client_decision_point);
  if (forClient.length > 0) {
    head.push({
      type: 'section',
      block_id: BLOCK.section('client'),
      text: {
        type: 'mrkdwn',
        text: truncate(
          `*🤝 クライアントにご判断いただきたい点*\n${forClient
            .map((f) => `• #${f.seq}（${RISK_LABEL[f.risk].label}）${esc(f.client_decision_point!)}`)
            .join('\n')}`,
        ),
      },
    });
  }

  if (r.overall_rewrite?.trim()) {
    head.push({
      type: 'section',
      block_id: BLOCK.section('rewrite'),
      text: {
        type: 'mrkdwn',
        text: truncate(`*✍️ 全体リライト案*（守り寄り）\n${quoteLines(r.overall_rewrite)}`),
      },
    });
  }

  if (r.missing_info.length > 0) {
    head.push({
      type: 'section',
      block_id: BLOCK.section('missing'),
      text: { type: 'mrkdwn', text: truncate(`*判断に必要な不足情報*\n${r.missing_info.map((m) => `• ${esc(m)}`).join('\n')}`) },
    });
  }

  head.push({
    type: 'section',
    block_id: BLOCK.section('list'),
    text: {
      type: 'mrkdwn',
      text:
        findings.length > 0
          ? truncate(
              `*指摘一覧*\n${findings
                .map(
                  (f) =>
                    `${RISK_LABEL[f.risk].emoji} #${f.seq} ${HANDLING_LABEL[f.handling].emoji} ${esc(f.location)}${f.quoted_text ? `「${esc(truncateInline(f.quoted_text))}」` : ''}`,
                )
                .join('\n')}`,
            )
          : '指摘事項はありませんでした。',
    },
  });

  head.push({
    type: 'context',
    elements: [
      { type: 'mrkdwn', text: DISCLAIMER },
      {
        type: 'mrkdwn',
        text: `修正版はこのスレッドに投稿すると再審査します｜${esc(out.model)}｜${out.promptVersion}｜${Math.round(out.durationMs / 1000)}秒`,
      },
    ],
  });

  const messages: SlackMessage[] = [{ text: `${risk.emoji} 審査結果：${risk.label}（指摘${findings.length}件）`, blocks: head }];

  for (let i = 0; i < findings.length; i += FINDINGS_PER_MESSAGE) {
    const chunk = findings.slice(i, i + FINDINGS_PER_MESSAGE);
    const blocks: KnownBlock[] = [];
    chunk.forEach((f, j) => {
      if (j > 0) blocks.push({ type: 'divider' });
      blocks.push(...findingBlocks(f, f.seq, isRereview));
    });
    messages.push({ text: `指摘の詳細 #${chunk[0]!.seq}〜#${chunk[chunk.length - 1]!.seq}`, blocks });
  }
  return messages;
}

function findingBlocks(f: ReviewFinding, seq: number, isRereview: boolean): KnownBlock[] {
  const risk = RISK_LABEL[f.risk];
  const handling = HANDLING_LABEL[f.handling];
  const tags = [
    ISSUE_TYPE_LABEL[f.issue_type] ?? f.issue_type,
    f.legal_or_operational === 'legal' ? '法的論点' : '表現・運用上の論点',
    f.scope === 'overall' ? '全体印象' : '個別表現',
    isRereview ? `${RESOLUTION_LABEL[f.resolution_status]}${f.previous_ref ? `（前回${f.previous_ref}）` : ''}` : null,
  ].filter(Boolean);

  const lines = [
    `${risk.emoji} *#${seq} ${risk.label}｜${handling.emoji} ${handling.label}｜${esc(f.location)}*`,
    `_${tags.join(' ／ ')}_`,
    f.quoted_text ? `> ${esc(f.quoted_text).replace(/\n/g, '\n> ')}` : null,
    `*判断理由*：${esc(f.reason)}`,
    f.consumer_impression ? `*消費者印象*：${esc(f.consumer_impression)}` : null,
  ].filter((l): l is string => l !== null);

  const blocks: KnownBlock[] = [
    {
      type: 'section',
      block_id: BLOCK.finding(seq),
      text: { type: 'mrkdwn', text: truncate(lines.join('\n')) },
      accessory: {
        type: 'overflow',
        action_id: FEEDBACK_ACTION,
        options: (Object.keys(VERDICT_LABEL) as (keyof typeof VERDICT_LABEL)[]).map((v) => ({
          text: { type: 'plain_text', text: `${{ valid: '👍', over_detection: '🙅', suggestion_adopted: '✍️' }[v]} ${VERDICT_LABEL[v]}` },
          value: `${v}|${seq}`,
        })),
      },
    },
  ];

  const fixes = [
    ...f.rewrites.map(
      (w) =>
        `• ${REWRITE_LABEL[w.style].emoji} ${REWRITE_LABEL[w.style].label}（対応後 ${RISK_LABEL[w.risk_after].label}）：${esc(w.text)}${w.note ? `\n　_※${esc(w.note)}_` : ''}`,
    ),
    ...f.suggestions.map((s) => `• ${esc(s)}`),
  ];
  const actions = [
    fixes.length > 0 ? `*修正案*\n${fixes.join('\n')}` : null,
    f.if_kept ? `*このまま使う場合*：${esc(f.if_kept)}` : null,
    f.handling === 'client_decision' && f.client_decision_point ? `*🤝 クライアントにご判断いただきたいこと*：${esc(f.client_decision_point)}` : null,
  ].filter((l): l is string => l !== null);
  if (actions.length > 0) {
    blocks.push({
      type: 'section',
      block_id: BLOCK.section(`sug_${seq}`),
      text: { type: 'mrkdwn', text: truncate(actions.join('\n')) },
    });
  }

  const meta: string[] = [];
  if (f.basis.length > 0) {
    meta.push(
      `📚 根拠：${f.basis.map((b) => `${esc(b.source)}${b.citation ? ` ${esc(b.citation)}` : ''}（${LAYER_LABEL[b.layer] ?? b.layer}）`).join(' ／ ')}`,
    );
  }
  if (f.missing_info.length > 0) meta.push(`❓ 不足情報：${f.missing_info.map(esc).join(' ／ ')}`);
  if (f.requires_human_review) meta.push(`👤 要確認：${f.human_reviewer_roles.map(esc).join('・') || '担当者'}`);
  if (meta.length > 0) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: truncate(meta.join('\n'), 2900) }] });
  return blocks;
}

function quoteLines(s: string): string {
  return s
    .trim()
    .split('\n')
    .map((l) => `> ${esc(l)}`)
    .join('\n');
}

function truncateInline(s: string): string {
  const one = s.replace(/\s+/g, ' ');
  return one.length > 30 ? `${one.slice(0, 29)}…` : one;
}
