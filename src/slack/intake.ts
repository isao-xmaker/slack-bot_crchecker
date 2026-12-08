import type { NewReviewRequest, Store } from '../db/repository.js';
import type { ChannelBindingRow, ReviewAssetRow, ReviewRequestRow, ReviewTrigger } from '../db/types.js';
import { screenSlackFiles, type SlackFileMeta } from '../ingest/fileValidation.js';
import type { ReviewQueue } from '../jobs/queue.js';
import type { ReviewService } from '../jobs/reviewService.js';
import type { Logger } from '../util/logger.js';
import { extractCopyText } from '../util/text.js';
import { ackMessage, describeTarget, needsInfoMessage, simpleMessage } from './blocks/messages.js';
import type { Poster } from './poster.js';

export interface IntakeConfig {
  reviewChannelIds: string[];
  triggerKeywords: string[];
  maxFileBytes: number;
  maxFiles: number;
  externalAiApproved: boolean;
}

export interface IntakeDeps {
  store: Store;
  poster: Poster;
  queue: Pick<ReviewQueue, 'enqueue'>;
  service: Pick<ReviewService, 'loadKnowledge'>;
  ingest: (requestId: string, files: SlackFileMeta[]) => Promise<{ assets: ReviewAssetRow[]; failures: string[] }>;
  config: IntakeConfig;
  logger: Logger;
}

export interface IncomingMessage {
  teamId: string | null;
  channelId: string;
  ts: string;
  threadTs: string | null;
  userId: string;
  text: string;
  files: SlackFileMeta[];
  botUserId: string | null;
}

export type MessageDecision =
  | { kind: 'ignore'; reason: string }
  | { kind: 'new'; trigger: ReviewTrigger; threadTs: string }
  | { kind: 'rereview'; parent: ReviewRequestRow };

const REREVIEW_WORDS = ['再審査', '再チェック', '修正版'];

export interface ModalSubmission {
  teamId: string | null;
  channelId: string;
  userId: string;
  requestId?: string | undefined;
  productId: string | null;
  clientId: string | null;
  categoryCode: string | null;
  media: string | null;
  targets: string[];
  copy: string | null;
  extra: string | null;
  files: SlackFileMeta[];
}

export class IntakeService {
  constructor(private readonly deps: IntakeDeps) {}

  /** メッセージが審査依頼かどうかを判定する（副作用なし） */
  async decide(msg: IncomingMessage, binding: ChannelBindingRow | null): Promise<MessageDecision> {
    const { config, store } = this.deps;
    const mentioned = !!msg.botUserId && msg.text.includes(`<@${msg.botUserId}>`);
    const keyword = config.triggerKeywords.some((k) => msg.text.includes(k));

    if (config.reviewChannelIds.length > 0 && !config.reviewChannelIds.includes(msg.channelId)) {
      return { kind: 'ignore', reason: 'channel not allowed' };
    }

    const isThreadReply = !!msg.threadTs && msg.threadTs !== msg.ts;
    if (isThreadReply) {
      const parent = await store.findLatestCompletedInThread(msg.channelId, msg.threadTs!);
      if (parent) {
        const wantsRereview = msg.files.length > 0 || mentioned || REREVIEW_WORDS.some((w) => msg.text.includes(w));
        return wantsRereview ? { kind: 'rereview', parent } : { kind: 'ignore', reason: 'chat in review thread' };
      }
    }

    if (!keyword && !mentioned) return { kind: 'ignore', reason: 'no trigger' };
    if (keyword && !mentioned && binding && !binding.auto_review_enabled) {
      return { kind: 'ignore', reason: 'auto review disabled for channel' };
    }
    return { kind: 'new', trigger: mentioned ? 'mention' : 'keyword', threadTs: msg.threadTs ?? msg.ts };
  }

  /** Slack メッセージから審査を受け付ける */
  async handleMessage(msg: IncomingMessage): Promise<void> {
    const { store, logger } = this.deps;
    const binding = await store.getChannelBinding(msg.channelId);
    const decision = await this.decide(msg, binding);
    if (decision.kind === 'ignore') {
      logger.debug({ channel: msg.channelId, ts: msg.ts, reason: decision.reason }, 'message ignored');
      return;
    }
    // Slack のリトライ・複数インスタンスでの二重処理を防ぐ
    if (!(await store.claimEvent(`msg:${msg.channelId}:${msg.ts}`))) return;

    const copy = extractCopyText(msg.text, [...this.deps.config.triggerKeywords, ...REREVIEW_WORDS]);
    if (decision.kind === 'rereview') {
      const p = decision.parent;
      await this.accept(
        {
          slack_team_id: msg.teamId,
          slack_channel_id: msg.channelId,
          slack_thread_ts: p.slack_thread_ts,
          slack_message_ts: msg.ts,
          requested_by: msg.userId,
          trigger: 'rereview',
          client_id: p.client_id,
          product_id: p.product_id,
          category_code: p.category_code,
          media: p.media,
          targets: p.targets,
          // 本文にコピーがなければ前回のコピーを引き継ぐ（画像だけ差し替えたケース）
          copy_text: copy.length > 0 ? copy : p.copy_text,
          extra_context: p.extra_context,
          parent_request_id: p.id,
          revision_no: p.revision_no + 1,
        },
        msg.files,
        { reuseImagesFrom: msg.files.length === 0 ? p.id : null },
      );
      return;
    }

    await this.accept(
      {
        slack_team_id: msg.teamId,
        slack_channel_id: msg.channelId,
        slack_thread_ts: decision.threadTs,
        slack_message_ts: msg.ts,
        requested_by: msg.userId,
        trigger: decision.trigger,
        client_id: binding?.client_id ?? null,
        product_id: binding?.product_id ?? null,
        category_code: binding?.category_code ?? null,
        media: binding?.default_media ?? null,
        targets: msg.files.length > 0 ? ['banner', 'copy'] : ['copy'],
        copy_text: copy.length > 0 ? copy : null,
      },
      msg.files,
      { reuseImagesFrom: null },
    );
  }

  /** /check-creative モーダルからの依頼 */
  async handleModal(sub: ModalSubmission): Promise<void> {
    const { store, poster } = this.deps;

    // 不足情報の補完（既存依頼を更新して審査へ）
    if (sub.requestId) {
      const req = await store.getRequest(sub.requestId);
      if (!req || req.status !== 'needs_info') {
        await poster.ephemeral(sub.channelId, sub.userId, 'この依頼はすでに審査済み、または受付中です。');
        return;
      }
      await store.updateRequest(req.id, {
        product_id: sub.productId ?? req.product_id,
        client_id: sub.clientId ?? req.client_id,
        category_code: sub.categoryCode ?? req.category_code,
        media: sub.media ?? req.media,
        targets: sub.targets.length > 0 ? sub.targets : req.targets,
        extra_context: sub.extra ?? req.extra_context,
      });
      await store.audit(sub.userId, 'review.info_completed', 'review_request', req.id);
      await this.startOrAskInfo(req.id, true);
      return;
    }

    // 新規依頼：スレッドの親メッセージを作る
    const knowledge = await this.deps.service.loadKnowledge({
      client_id: sub.clientId,
      product_id: sub.productId,
      category_code: sub.categoryCode,
      media: sub.media,
    });
    const parentTs = await poster.post(
      sub.channelId,
      simpleMessage(
        `📝 *審査依頼*（<@${sub.userId}>）\n${describeTarget(knowledge, sub.media)}${sub.copy ? `\n> ${sub.copy.slice(0, 500).replace(/\n/g, '\n> ')}` : ''}`,
      ),
    );
    if (!parentTs) throw new Error('failed to post request message');

    await this.accept(
      {
        slack_team_id: sub.teamId,
        slack_channel_id: sub.channelId,
        slack_thread_ts: parentTs,
        slack_message_ts: parentTs,
        requested_by: sub.userId,
        trigger: 'command',
        client_id: sub.clientId ?? knowledge.product?.client_id ?? null,
        product_id: sub.productId,
        category_code: sub.categoryCode ?? knowledge.product?.category_code ?? null,
        media: sub.media,
        targets: sub.targets,
        copy_text: sub.copy,
        extra_context: sub.extra,
      },
      sub.files,
      { reuseImagesFrom: null },
    );
  }

  /** 「不明のまま審査」ボタン */
  async proceedWithoutCategory(requestId: string, userId: string): Promise<void> {
    const req = await this.deps.store.getRequest(requestId);
    if (!req || req.status !== 'needs_info') return;
    await this.deps.store.audit(userId, 'review.proceed_without_category', 'review_request', requestId);
    await this.startOrAskInfo(requestId, true);
  }

  // -------------------------------------------------------------------

  private async accept(base: NewReviewRequest, files: SlackFileMeta[], opts: { reuseImagesFrom: string | null }) {
    const { store, poster, config } = this.deps;
    const screening = screenSlackFiles(files, { maxBytes: config.maxFileBytes, maxFiles: config.maxFiles });

    const req = await store.createRequest({ ...base, status: 'received' });
    await store.audit(base.requested_by, 'review.requested', 'review_request', req.id, {
      trigger: base.trigger,
      files: files.length,
      parent: base.parent_request_id ?? null,
    });

    if (!config.externalAiApproved) {
      await store.updateRequest(req.id, { status: 'blocked', error_message: 'EXTERNAL_AI_SENDING_APPROVED=false' });
      await poster.post(
        req.slack_channel_id,
        simpleMessage(
          '⛔ 外部AIサービスへの素材送信が、まだ社内規程・契約上の確認済みとして設定されていないため、審査を実行できません。管理者に `EXTERNAL_AI_SENDING_APPROVED` の設定を確認してください。',
        ),
        req.slack_thread_ts,
      );
      return;
    }

    const knowledge = await this.deps.service.loadKnowledge(req);
    const ackTs = await poster.post(
      req.slack_channel_id,
      ackMessage({
        target: describeTarget(knowledge, req.media),
        imageCount: screening.accepted.length,
        hasCopy: !!req.copy_text,
        revisionNo: req.revision_no,
        failures: screening.rejected.map((r) => r.reason),
        stage: '素材を取り込んでいます',
      }),
      req.slack_thread_ts,
    );
    await store.updateRequest(req.id, { ack_message_ts: ackTs ?? null });

    const { assets, failures } = await this.deps.ingest(req.id, screening.accepted);
    let imageCount = assets.length;
    if (opts.reuseImagesFrom) imageCount += await this.reuseImages(opts.reuseImagesFrom, req.id);

    const allFailures = [...screening.rejected.map((r) => r.reason), ...failures];
    if (ackTs) {
      await poster.update(
        req.slack_channel_id,
        ackTs,
        ackMessage({
          target: describeTarget(knowledge, req.media),
          imageCount,
          hasCopy: !!req.copy_text,
          revisionNo: req.revision_no,
          failures: allFailures,
          stage: '審査待ち',
        }),
      );
    }

    if (imageCount === 0 && !req.copy_text) {
      await store.updateRequest(req.id, { status: 'failed', error_message: 'no reviewable content' });
      await poster.post(
        req.slack_channel_id,
        simpleMessage('審査できる素材がありませんでした。画像（PNG/JPEG/WebP/GIF）を添付するか、本文に広告コピーを記載してください。'),
        req.slack_thread_ts,
      );
      return;
    }

    await this.startOrAskInfo(req.id, req.trigger === 'rereview');
  }

  /** 商材区分が確定していれば審査を開始、未確定なら Slack 上で確認する */
  private async startOrAskInfo(requestId: string, allowUnknownCategory: boolean) {
    const { store, poster, queue } = this.deps;
    const req = await store.getRequest(requestId);
    if (!req) return;
    const knowledge = await this.deps.service.loadKnowledge(req);
    const categoryKnown = !!knowledge.category && knowledge.category.code !== 'unknown';

    if (!categoryKnown && !allowUnknownCategory) {
      await store.updateRequest(req.id, { status: 'needs_info' });
      const missing = ['商材区分（健康食品／機能性表示食品／化粧品／医薬部外品 など）'];
      if (!knowledge.product) missing.push('商品（登録済みなら、訴求可能範囲・エビデンスも参照して審査します）');
      await poster.post(req.slack_channel_id, needsInfoMessage(req.id, missing), req.slack_thread_ts);
      return;
    }
    await queue.enqueue(req.id);
  }

  /** 再審査でコピーだけ修正された場合、前回の画像を引き継ぐ */
  private async reuseImages(fromRequestId: string, toRequestId: string): Promise<number> {
    const prev = await this.deps.store.listAssets(fromRequestId);
    let n = 0;
    for (const a of prev) {
      if (a.kind !== 'image' || !a.storage_path || a.deleted_at) continue;
      await this.deps.store.addAsset({
        request_id: toRequestId,
        kind: 'image',
        slack_file_id: a.slack_file_id,
        file_name: a.file_name,
        mime_type: a.mime_type,
        size_bytes: a.size_bytes,
        sha256: a.sha256,
        storage_path: a.storage_path,
        // 同じ実ファイルを参照するため、削除タイミングを揃える
        expires_at: a.expires_at,
      });
      n += 1;
    }
    return n;
  }
}
