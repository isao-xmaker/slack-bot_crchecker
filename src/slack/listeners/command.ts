import type { App } from '@slack/bolt';
import type { KnownBlock } from '@slack/types';
import type { Store } from '../../db/repository.js';
import type { Logger } from '../../util/logger.js';
import { escapeMrkdwn as esc, truncate } from '../../util/text.js';
import { VERDICT_LABEL } from '../blocks/labels.js';
import { IDS } from '../ids.js';
import { buildRequestModal } from '../views/requestModal.js';

const HELP = [
  '*薬事・景表チェック Bot の使い方*',
  '• 審査用チャンネルに画像とコピーを投稿し「薬事チェックお願いします」と書く（または Bot をメンション）',
  '• `/check-creative` … クライアント・商品・商材区分・媒体を指定して審査を依頼',
  '• 結果スレッドに修正版の画像（またはコピー）を投稿 … 前回指摘との差分を踏まえて再審査',
  '• `/check-creative pending` … 承認待ちのフィードバック一覧（責任者のみ）',
  'AIの審査は一次審査・判断補助です。最終判断は権限を持つ担当者が行ってください。',
].join('\n');

export async function loadModalData(store: Store, userId: string, channelId: string) {
  const [clients, products, categories, binding, role] = await Promise.all([
    store.listClients(),
    store.listProducts(),
    store.listCategories(),
    store.getChannelBinding(channelId),
    store.getUserRole(userId),
  ]);
  // クライアント単位のアクセス制御（client_ids が空 = 全クライアント）
  const allowed = role && role.client_ids.length > 0 ? new Set(role.client_ids) : null;
  return {
    clients: allowed ? clients.filter((c) => allowed.has(c.id)) : clients,
    products: allowed ? products.filter((p) => allowed.has(p.client_id)) : products,
    categories,
    binding,
  };
}

export function registerCommand(app: App, store: Store, logger: Logger) {
  app.command(IDS.command, async ({ ack, command, client, respond }) => {
    await ack();
    const sub = command.text.trim().toLowerCase();

    if (sub === 'help') {
      await respond({ response_type: 'ephemeral', text: HELP });
      return;
    }

    if (sub === 'pending') {
      const role = await store.getUserRole(command.user_id);
      if (!role || (role.role !== 'approver' && role.role !== 'admin')) {
        await respond({ response_type: 'ephemeral', text: '承認待ちフィードバックの確認は責任者（approver / admin）のみ行えます。' });
        return;
      }
      const pending = await store.listPendingFeedback(10);
      if (pending.length === 0) {
        await respond({ response_type: 'ephemeral', text: '承認待ちのフィードバックはありません。' });
        return;
      }
      const blocks: KnownBlock[] = [{ type: 'header', text: { type: 'plain_text', text: `承認待ちフィードバック（${pending.length}件）` } }];
      for (const fb of pending) {
        const finding = fb.finding_id ? await store.getFinding(fb.finding_id) : null;
        blocks.push(
          { type: 'divider' },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: truncate(
                [
                  `*${VERDICT_LABEL[fb.verdict] ?? fb.verdict}*（<@${fb.slack_user_id}>）依頼 \`${fb.request_id.slice(0, 8)}\``,
                  finding ? `指摘：${esc(finding.location)}${finding.quoted_text ? `「${esc(finding.quoted_text)}」` : ''}` : '指摘：（全体への報告）',
                  fb.comment ? `コメント：${esc(fb.comment)}` : null,
                ]
                  .filter(Boolean)
                  .join('\n'),
              ),
            },
          },
          {
            type: 'actions',
            elements: [
              { type: 'button', style: 'primary', action_id: IDS.feedbackApprove, text: { type: 'plain_text', text: '承認してナレッジ反映' }, value: fb.id },
              { type: 'button', style: 'danger', action_id: IDS.feedbackReject, text: { type: 'plain_text', text: '却下' }, value: fb.id },
            ],
          },
        );
      }
      await respond({ response_type: 'ephemeral', text: '承認待ちフィードバック', blocks });
      return;
    }

    try {
      const data = await loadModalData(store, command.user_id, command.channel_id);
      await client.views.open({
        trigger_id: command.trigger_id,
        view: buildRequestModal({ channelId: command.channel_id }, { ...data, completingExisting: false, prefill: { copy: command.text || null } }),
      });
    } catch (e) {
      logger.error({ err: String(e) }, 'failed to open request modal');
      await respond({
        response_type: 'ephemeral',
        text: 'モーダルを開けませんでした。Bot がこのチャンネルに参加しているか確認してください。',
      });
    }
  });
}
