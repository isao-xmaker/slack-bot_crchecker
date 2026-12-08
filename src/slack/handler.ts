import pLimit from 'p-limit';
import { findCategory, isKnownCategory, type Category } from '../knowledge/categories.js';
import { ConfigError, findProduct, rulesFor, type ClientConfig, type LoadedConfig, type ProductConfig } from '../knowledge/clientConfig.js';
import type { LawLibrary } from '../knowledge/lawLibrary.js';
import type { ReviewContext, Reviewer } from '../review/reviewer.js';
import { UserFacingError } from '../util/errors.js';
import type { JsonlWriter } from '../util/jsonl.js';
import type { Logger } from '../util/logger.js';
import { escapeMrkdwn as esc } from '../util/text.js';
import { ackMessage, askCategoryMessage, BLOCKED_MESSAGE, HELP_TEXT, simpleMessage } from './blocks/messages.js';
import { buildResultMessages, type SlackMessage } from './blocks/result.js';
import type { SlackFileMeta } from './fileValidation.js';
import { downloadImages } from './files.js';
import { analyzeThread, isOurs, REREVIEW_WORDS, resolveMaterial, type ThreadMessage, type ThreadState } from './thread.js';

/** Slack への読み書き（テストではモックに差し替える） */
export interface SlackApi {
  replies(channel: string, threadTs: string): Promise<ThreadMessage[]>;
  post(channel: string, msg: SlackMessage, threadTs?: string): Promise<string | undefined>;
  update(channel: string, ts: string, msg: SlackMessage): Promise<void>;
  ephemeral(channel: string, user: string, text: string, threadTs?: string): Promise<void>;
}

export interface IncomingMessage {
  channelId: string;
  ts: string;
  threadTs: string | null;
  userId: string;
  text: string;
  files: SlackFileMeta[];
  botUserId: string | null;
  botId: string | null;
}

export interface HandlerConfig {
  reviewChannelIds: string[];
  triggerKeywords: string[];
  externalAiApproved: boolean;
  botToken: string;
  maxFileBytes: number;
  maxFiles: number;
  maxLawDocuments: number;
  concurrency: number;
}

export interface HandlerDeps {
  slack: SlackApi;
  reviewer: Pick<Reviewer, 'run'>;
  loadConfig: () => LoadedConfig;
  law: Pick<LawLibrary, 'select'>;
  reviewLog: Pick<JsonlWriter, 'append'>;
  config: HandlerConfig;
  logger: Logger;
  fetchFn?: typeof fetch;
}

const HELP_WORDS = /使い方|ヘルプ|help/i;
const INTERRUPTED = '⚠️ Bot の再起動で審査が中断されました。このスレッドに「再審査」と書いてやり直してください。';
const SPEC_RE = /(区分|商品)\s*[:：]/;

/** 同じ投稿を二重に受け付けないための記録（Slack のイベント再送対策。1台で動かす前提） */
class RecentKeys {
  private readonly keys = new Set<string>();
  constructor(private readonly max: number) {}
  claim(key: string): boolean {
    if (this.keys.has(key)) return false;
    this.keys.add(key);
    if (this.keys.size > this.max) this.keys.delete(this.keys.values().next().value!);
    return true;
  }
}

export class ReviewHandler {
  private readonly seen = new RecentKeys(5000);
  private readonly limit: ReturnType<typeof pLimit>;
  private readonly jobs = new Set<Promise<void>>();
  /** 受け付けたがまだ結果を返していない審査（停止時に「中断」と知らせるため） */
  private readonly inFlight = new Map<string, { channel: string; ackTs: string; msg: () => SlackMessage }>();
  private stopping = false;

  constructor(private readonly deps: HandlerDeps) {
    this.limit = pLimit(deps.config.concurrency);
  }

  /** Slack の投稿を受け取り、審査依頼なら受け付ける（審査そのものはバックグラウンドで実行） */
  async handleMessage(msg: IncomingMessage): Promise<void> {
    const { config, slack, logger } = this.deps;
    if (config.reviewChannelIds.length > 0 && !config.reviewChannelIds.includes(msg.channelId)) return;

    const bot = { userId: msg.botUserId, botId: msg.botId };
    const mentioned = !!msg.botUserId && msg.text.includes(`<@${msg.botUserId}>`);
    const keyword = config.triggerKeywords.some((k) => msg.text.includes(k));
    const isThreadReply = !!msg.threadTs && msg.threadTs !== msg.ts;
    if (!isThreadReply && !keyword && !mentioned) return;

    // スレッド返信は、依頼になり得る投稿のときだけスレッドを読み、Bot が関わっているスレッドかどうかを確かめる
    let thread: ThreadMessage[] = [];
    let state: ThreadState = { hasBotActivity: false, rounds: 0, previous: null };
    if (isThreadReply && !keyword && !mentioned) {
      const maybe = msg.files.length > 0 || REREVIEW_WORDS.some((w) => msg.text.includes(w)) || SPEC_RE.test(msg.text);
      if (!maybe) return;
    }
    if (isThreadReply) {
      thread = await slack.replies(msg.channelId, msg.threadTs!);
      state = analyzeThread(thread, bot);
      if (!keyword && !mentioned && !state.hasBotActivity) return;
    }

    if (!this.seen.claim(`${msg.channelId}:${msg.ts}`)) return;
    const rootTs = msg.threadTs ?? msg.ts;

    if (mentioned && HELP_WORDS.test(msg.text)) {
      await slack.post(msg.channelId, simpleMessage(HELP_TEXT), rootTs);
      return;
    }

    // 素材：Bot が関わるスレッドならスレッド全体から（再審査・区分の後追い指定）。
    // Bot が関わっていないスレッドでの依頼は、スレッドの親投稿と今回の投稿から（関係のない返信をコピーとして送らない）
    const current: ThreadMessage = { ts: msg.ts, user: msg.userId, text: msg.text, files: msg.files };
    const others = thread.filter((m) => !isOurs(m, bot) && !m.botId && m.ts !== msg.ts);
    const userMessages = state.hasBotActivity
      ? [...others, current]
      : [...others.filter((m) => m.ts === msg.threadTs), current];
    const material = resolveMaterial(userMessages, config.triggerKeywords, msg.botUserId);
    if (material.files.length === 0 && !material.copy && material.categorySpec === null && material.productSpec === null) {
      await slack.post(msg.channelId, simpleMessage(`審査する画像・コピーが見つかりませんでした。\n${HELP_TEXT}`), rootTs);
      return;
    }

    let cfg: LoadedConfig;
    try {
      cfg = this.deps.loadConfig();
    } catch (e) {
      logger.error({ err: String(e) }, 'failed to load config');
      await slack.post(
        msg.channelId,
        simpleMessage(`❌ 設定ファイルに誤りがあるため審査できません。管理者に連絡してください。${e instanceof ConfigError ? `\n\`\`\`${esc(e.message)}\`\`\`` : ''}`),
        rootTs,
      );
      return;
    }

    if (!config.externalAiApproved) {
      await slack.post(msg.channelId, simpleMessage(BLOCKED_MESSAGE), rootTs);
      return;
    }

    const resolved = resolveContext(cfg, msg.channelId, material.productSpec, material.categorySpec);
    if (material.categorySpec === 'invalid') {
      await slack.post(msg.channelId, askCategoryMessage(material.invalidCategoryValue), rootTs);
      return;
    }
    // 区分が分からなければ推測で審査しない（再審査では前回と同じ条件で続ける）
    if (!resolved.category && state.rounds === 0) {
      await slack.post(msg.channelId, askCategoryMessage(null), rootTs);
      return;
    }

    const revisionNo = state.rounds + 1;
    const target = describeTarget(resolved);
    const ackTs = await slack.post(
      msg.channelId,
      ackMessage({ revisionNo, target, imageCount: material.files.length, hasCopy: !!material.copy, notes: resolved.notes, failures: [], stage: '審査待ち' }),
      rootTs,
    );

    const key = `${msg.channelId}:${msg.ts}`;
    if (ackTs) {
      this.inFlight.set(key, {
        channel: msg.channelId,
        ackTs,
        msg: () =>
          ackMessage({ revisionNo, target, imageCount: material.files.length, hasCopy: !!material.copy, notes: resolved.notes, failures: [], stage: INTERRUPTED }),
      });
    }
    const job = this.limit(async () => {
      if (this.stopping) return; // 停止中は待機中の審査を始めない（中断として知らせる）
      try {
        await this.runReview({ msg, rootTs, ackTs, revisionNo, target, material, resolved, previous: state.previous });
      } finally {
        this.inFlight.delete(key);
      }
    }).finally(() => this.jobs.delete(job));
    this.jobs.add(job);
  }

  /**
   * 停止する。実行中の審査を graceMs まで待ち、終わらなかったもの（待機中を含む）は
   * 受付メッセージを「中断」に書き換える。利用者はスレッドに「再審査」と書けばやり直せる。
   */
  async shutdown(graceMs: number): Promise<void> {
    this.stopping = true;
    await Promise.race([this.idle(), new Promise((r) => setTimeout(r, graceMs))]);
    const left = [...this.inFlight.values()];
    this.inFlight.clear();
    await Promise.allSettled(left.map((j) => this.deps.slack.update(j.channel, j.ackTs, j.msg())));
    if (left.length > 0) this.deps.logger.warn({ interrupted: left.length }, 'reviews interrupted by shutdown');
  }

  /** 実行中・待機中の審査がすべて終わるまで待つ（テスト・停止時用） */
  async idle(): Promise<void> {
    while (this.jobs.size > 0) await Promise.allSettled([...this.jobs]);
  }

  get pending(): number {
    return this.jobs.size;
  }

  private async runReview(p: {
    msg: IncomingMessage;
    rootTs: string;
    ackTs: string | undefined;
    revisionNo: number;
    target: string;
    material: ReturnType<typeof resolveMaterial>;
    resolved: ResolvedContext;
    previous: ThreadState['previous'];
  }): Promise<void> {
    const { slack, config, logger } = this.deps;
    const { msg, rootTs, ackTs } = p;
    const updateAck = async (stage: string, failures: string[] = [], imageCount = p.material.files.length) => {
      const m = ackMessage({ revisionNo: p.revisionNo, target: p.target, imageCount, hasCopy: !!p.material.copy, notes: p.resolved.notes, failures, stage });
      if (ackTs) await slack.update(msg.channelId, ackTs, m).catch((e) => logger.warn({ err: String(e) }, 'failed to update ack'));
    };

    try {
      const { images, failures } = await downloadImages(p.material.files, {
        botToken: config.botToken,
        maxBytes: config.maxFileBytes,
        maxFiles: config.maxFiles,
        ...(this.deps.fetchFn ? { fetchFn: this.deps.fetchFn } : {}),
      });
      if (images.length === 0 && !p.material.copy) {
        await updateAck('❌ 審査できる素材がありません。画像（PNG/JPEG/WebP/GIF）を添付するか、本文に広告コピーを書いてください。', failures, 0);
        return;
      }
      await updateAck('⏳ AI が審査しています（1〜3分）', failures, images.length);

      const r = p.resolved;
      const context: ReviewContext = {
        client: r.client,
        product: r.product,
        category: r.category,
        media: r.media,
        rules: rulesFor(r.client, r.media),
        cases: r.client?.cases ?? [],
        lawDocuments: this.deps.law.select(r.category?.code ?? null, config.maxLawDocuments),
      };
      const out = await this.deps.reviewer.run({ copyText: p.material.copy, images, context, previous: p.previous });

      for (const m of buildResultMessages(out, { revisionNo: p.revisionNo, target: p.target })) {
        await slack.post(msg.channelId, m, rootTs);
      }
      await updateAck(`✅ 審査が完了しました（${Math.round(out.durationMs / 1000)}秒）`, failures, images.length);

      await this.deps.reviewLog
        .append({
          channel: msg.channelId,
          thread_ts: rootTs,
          requested_by: msg.userId,
          revision: p.revisionNo,
          client: r.client?.id ?? null,
          product: r.product?.name ?? null,
          category: r.category?.code ?? null,
          media: r.media,
          images: images.length,
          overall_risk: out.result.overall_risk,
          findings: out.result.findings.map((f, i) => ({ seq: i + 1, risk: f.risk, issue_type: f.issue_type, location: f.location, quoted_text: f.quoted_text })),
          law_documents: out.lawDocumentKeys,
          usage: out.usage,
          model: out.model,
          prompt_version: out.promptVersion,
          duration_ms: out.durationMs,
        })
        .catch((e) => logger.warn({ err: String(e) }, 'failed to write review log'));
    } catch (e) {
      logger.error({ err: e instanceof Error ? e.message : String(e), channel: msg.channelId, thread: rootTs }, 'review failed');
      const reason = e instanceof UserFacingError ? e.message : '審査中にエラーが発生しました。時間をおいて、このスレッドに「再審査」と書いて再度お試しください。';
      await updateAck(`❌ ${reason}`);
    }
  }
}

export interface ResolvedContext {
  client: ClientConfig | null;
  product: ProductConfig | null;
  category: Category | null;
  media: string | null;
  /** 利用者に伝える注意（商品が見つからない等） */
  notes: string[];
}

/**
 * チャンネルの既定値と依頼文の指定から、クライアント・商品・商材区分・媒体を決める。
 * 優先順位: 依頼文の指定 ＞ チャンネルの既定値 ＞ 商品に登録された区分
 * 他クライアントの情報を混ぜないよう、商品はチャンネルのクライアントの中から探す。
 */
export function resolveContext(
  cfg: LoadedConfig,
  channelId: string,
  productSpec: string | null,
  categorySpec: Category | 'invalid' | null,
): ResolvedContext {
  const ch = cfg.channels[channelId];
  const notes: string[] = [];
  let client = ch?.client ? (cfg.clients.get(ch.client) ?? null) : null;
  let product: ProductConfig | null = null;

  const productName = productSpec ?? ch?.product ?? null;
  if (productName) {
    if (client) {
      product = findProduct(client, productName);
    } else {
      // チャンネルにクライアントが設定されていない場合は、商品名が一意に決まるときだけ使う
      const matches = [...cfg.clients.values()].flatMap((c) => {
        const p = findProduct(c, productName);
        return p ? [{ c, p }] : [];
      });
      if (matches.length === 1) {
        client = matches[0]!.c;
        product = matches[0]!.p;
      } else if (matches.length > 1) {
        notes.push(`商品「${productName}」が複数のクライアントに登録されているため特定できませんでした（チャンネルにクライアントを設定してください）。`);
      }
    }
    if (!product && notes.length === 0) notes.push(`商品「${productName}」は設定に登録されていないため、商品情報なしで審査します。`);
  }

  const category =
    (categorySpec && categorySpec !== 'invalid' ? categorySpec : null) ??
    findCategory(ch?.category) ??
    findCategory(product?.category);

  return { client, product, category, media: ch?.media ?? null, notes };
}

export function describeTarget(r: Pick<ResolvedContext, 'client' | 'product' | 'category' | 'media'>): string {
  return [
    `クライアント：${r.client ? esc(r.client.name) : '未指定'}`,
    `商品：${r.product ? esc(r.product.name) : '未指定'}`,
    `商材区分：${r.category ? esc(r.category.name) : '未指定'}${r.category && !isKnownCategory(r.category) ? '（判定保留あり）' : ''}`,
    `媒体：${r.media ? esc(r.media) : '未指定'}`,
  ].join('｜');
}
