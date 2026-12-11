import pLimit from 'p-limit';
import { findCategory, isKnownCategory, type Category } from '../knowledge/categories.js';
import { ConfigError, findProduct, rulesFor, type ClientConfig, type LoadedConfig, type ProductConfig } from '../knowledge/clientConfig.js';
import type { LawLibrary } from '../knowledge/lawLibrary.js';
import type { LpCapturer } from '../lp/capture.js';
import type { VideoProcessor } from '../media/video.js';
import { buildReportHtml, formatJst } from '../report/html.js';
import type { PdfRenderer } from '../report/pdf.js';
import type { LpInput, ReviewContext, Reviewer, ReviewOutput } from '../review/reviewer.js';
import { UserFacingError } from '../util/errors.js';
import type { JsonlWriter } from '../util/jsonl.js';
import type { Logger } from '../util/logger.js';
import { escapeMrkdwn as esc } from '../util/text.js';
import { ackMessage, askCategoryMessage, BLOCKED_MESSAGE, HELP_TEXT, simpleMessage, type MaterialCounts } from './blocks/messages.js';
import { RISK_LABEL } from './blocks/labels.js';
import { buildResultMessages, type SlackMessage } from './blocks/result.js';
import { ALLOWED_IMAGE_TYPES, ALLOWED_VIDEO_TYPES, type KindLimits, type SlackFileMeta } from './fileValidation.js';
import { downloadMaterials } from './files.js';
import { analyzeThread, isOurs, REREVIEW_WORDS, resolveMaterial, type ThreadMessage, type ThreadState } from './thread.js';

/** Slack への読み書き（テストではモックに差し替える） */
export interface SlackApi {
  replies(channel: string, threadTs: string): Promise<ThreadMessage[]>;
  post(channel: string, msg: SlackMessage, threadTs?: string): Promise<string | undefined>;
  update(channel: string, ts: string, msg: SlackMessage): Promise<void>;
  ephemeral(channel: string, user: string, text: string, threadTs?: string): Promise<void>;
  /** スレッドにファイルを添付する（files:write が必要） */
  uploadFile(channel: string, threadTs: string, file: UploadFile): Promise<void>;
}

export interface UploadFile {
  bytes: Buffer;
  filename: string;
  title: string;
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
  image: KindLimits;
  /** null なら動画は受け付けない */
  video: KindLimits | null;
  /** 1回の依頼で取得する LP の上限（0 なら LP は扱わない） */
  maxLpUrls: number;
  maxLawDocuments: number;
  concurrency: number;
}

export interface HandlerDeps {
  slack: SlackApi;
  reviewer: Pick<Reviewer, 'run'>;
  loadConfig: () => LoadedConfig;
  law: Pick<LawLibrary, 'select'>;
  reviewLog: Pick<JsonlWriter, 'append'>;
  /** 動画の処理（ffmpeg・文字起こし）。未設定なら動画は扱わない */
  video?: Pick<VideoProcessor, 'process'> | null;
  /** LP の取得（ヘッドレスブラウザ）。未設定なら LP は扱わない */
  lp?: LpCapturer | null;
  /** 審査レポート（PDF）の作成。未設定ならレポートは添付しない */
  report?: PdfRenderer | null;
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
  /** ブラウザはメモリを多く使うため、LP の取得とレポートの PDF 化は 1 件ずつ */
  private readonly browserLimit = pLimit(1);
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
    // Bot 自身の投稿（レポートの PDF 添付など）には反応しない
    if (msg.botUserId && msg.userId === msg.botUserId) return;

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
    if (material.files.length === 0 && !material.copy && material.lpUrls.length === 0 && material.categorySpec === null && material.productSpec === null) {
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
    const reportTarget = describeTarget(resolved, (s) => s); // レポートは HTML 側でエスケープする
    const counts = this.expectedCounts(material);
    const ackTs = await slack.post(
      msg.channelId,
      ackMessage({ revisionNo, target, counts, hasCopy: !!material.copy, notes: resolved.notes, failures: [], stage: '審査待ち' }),
      rootTs,
    );

    const key = `${msg.channelId}:${msg.ts}`;
    if (ackTs) {
      this.inFlight.set(key, {
        channel: msg.channelId,
        ackTs,
        msg: () =>
          ackMessage({ revisionNo, target, counts, hasCopy: !!material.copy, notes: resolved.notes, failures: [], stage: INTERRUPTED }),
      });
    }
    const job = this.limit(async () => {
      if (this.stopping) return; // 停止中は待機中の審査を始めない（中断として知らせる）
      try {
        await this.runReview({
          msg,
          rootTs,
          ackTs,
          revisionNo,
          target,
          reportTarget,
          material,
          resolved,
          previous: state.previous,
          // 結果を投稿したら「中断」扱いから外す（レポートの作成中に停止しても、結果は届いている）
          delivered: () => this.inFlight.delete(key),
        });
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

  /** 受付時点で見込める素材の数（取り込み後に実数で書き換える） */
  private expectedCounts(material: ReturnType<typeof resolveMaterial>): MaterialCounts {
    const videoEnabled = !!this.deps.config.video && !!this.deps.video;
    const videos = videoEnabled ? material.files.filter((f) => (ALLOWED_VIDEO_TYPES as readonly string[]).includes(f.mimetype ?? '')).length : 0;
    const images = material.files.filter((f) => (ALLOWED_IMAGE_TYPES as readonly string[]).includes(f.mimetype ?? '')).length;
    return { images, videos, lps: Math.min(material.lpUrls.length, this.lpCapacity()) };
  }

  private lpCapacity(): number {
    return this.deps.lp ? this.deps.config.maxLpUrls : 0;
  }

  private async runReview(p: {
    msg: IncomingMessage;
    rootTs: string;
    ackTs: string | undefined;
    revisionNo: number;
    target: string;
    reportTarget: string;
    material: ReturnType<typeof resolveMaterial>;
    resolved: ResolvedContext;
    previous: ThreadState['previous'];
    delivered: () => void;
  }): Promise<void> {
    const { slack, config, logger } = this.deps;
    const { msg, rootTs, ackTs } = p;
    const notes = [...p.resolved.notes];
    const failures: string[] = [];
    let counts = this.expectedCounts(p.material);
    const updateAck = async (stage: string) => {
      const m = ackMessage({ revisionNo: p.revisionNo, target: p.target, counts, hasCopy: !!p.material.copy, notes, failures, stage });
      if (ackTs) await slack.update(msg.channelId, ackTs, m).catch((e) => logger.warn({ err: String(e) }, 'failed to update ack'));
    };

    try {
      if (counts.videos > 0 || counts.lps > 0) await updateAck('⏳ 動画・LP を取り込んでいます');
      const downloaded = await downloadMaterials(p.material.files, {
        botToken: config.botToken,
        image: config.image,
        video: config.video && this.deps.video ? { ...config.video, processor: this.deps.video } : null,
        ...(this.deps.fetchFn ? { fetchFn: this.deps.fetchFn } : {}),
      });
      const { images, videos } = downloaded;
      failures.push(...downloaded.failures);
      notes.push(...downloaded.notes);

      if (p.material.lpUrls.length > 0 && this.lpCapacity() === 0) {
        notes.push('LP の取得が設定されていないため、本文の URL は審査していません（管理者に連絡してください）。');
      } else if (p.material.lpUrls.length > this.lpCapacity()) {
        notes.push(`1回の依頼で審査できる LP は ${this.lpCapacity()} 件までのため、先頭の ${this.lpCapacity()} 件だけを審査します。`);
      }
      const lps: LpInput[] = [];
      for (const [i, url] of p.material.lpUrls.slice(0, this.lpCapacity()).entries()) {
        const label = `LP${i + 1}`;
        try {
          const r = await this.browserLimit(() => this.deps.lp!.capture(url, label));
          lps.push(r.lp);
          notes.push(...r.notes);
        } catch (e) {
          if (!(e instanceof UserFacingError)) logger.error({ err: e instanceof Error ? e.message : String(e) }, 'lp capture failed');
          failures.push(e instanceof UserFacingError ? e.message : `${label}: LP を取得できませんでした。`);
        }
      }
      counts = { images: images.length, videos: videos.length, lps: lps.length };

      if (images.length === 0 && videos.length === 0 && lps.length === 0 && !p.material.copy) {
        await updateAck('❌ 審査できる素材がありません。画像・動画を添付するか、LP の URL か広告コピーを本文に書いてください。');
        return;
      }
      await updateAck('⏳ AI が審査しています（1〜3分）');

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
      const out = await this.deps.reviewer.run({ copyText: p.material.copy, images, videos, lps, context, previous: p.previous });

      for (const m of buildResultMessages(out, { revisionNo: p.revisionNo, target: p.target })) {
        await slack.post(msg.channelId, m, rootTs);
      }
      const done = `✅ 審査が完了しました（${Math.round(out.durationMs / 1000)}秒）`;
      await updateAck(done);
      p.delivered();

      // レポート（PDF）は結果を返したあとに作る。失敗したときだけ受付メッセージに理由を足す
      const report = await this.attachReport(out, { channel: msg.channelId, rootTs, revisionNo: p.revisionNo, target: p.reportTarget });
      if (report === 'no_permission' || report === 'failed') {
        notes.push(
          report === 'no_permission'
            ? '審査レポート（PDF）を添付できませんでした（管理者向け：Slack アプリに files:write の権限が必要です）。審査結果はこのスレッドのメッセージで確認できます。'
            : '審査レポート（PDF）を作成できませんでした。審査結果はこのスレッドのメッセージで確認できます。',
        );
        await updateAck(done);
      }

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
          videos: videos.map((v) => ({ seconds: Math.round(v.durationSec), frames: v.frames.length, audio: v.audio.status })),
          lps: lps.length,
          report,
          overall_risk: out.result.overall_risk,
          findings: out.result.findings.map((f, i) => ({
            seq: i + 1,
            risk: f.risk,
            handling: f.handling,
            issue_type: f.issue_type,
            location: f.location,
            quoted_text: f.quoted_text,
          })),
          law_documents: out.lawDocumentKeys,
          usage: out.usage,
          model: out.model,
          prompt_version: out.promptVersion,
          duration_ms: out.durationMs,
        })
        .catch((e) => logger.warn({ err: String(e) }, 'failed to write review log'));
    } catch (e) {
      logger.error(
        {
          err: e instanceof Error ? e.message : String(e),
          ...(e instanceof UserFacingError && e.detail ? { detail: e.detail } : {}),
          ...(e instanceof Error && !(e instanceof UserFacingError) && e.stack ? { stack: e.stack.split('\n').slice(0, 6).join('\n') } : {}),
          channel: msg.channelId,
          thread: rootTs,
        },
        'review failed',
      );
      const reason =
        e instanceof UserFacingError
          ? e.message
          : e instanceof Error && e.message.startsWith('AI応答を解析できませんでした')
            ? 'AI の応答の形式が想定と違ったため、結果を表示できませんでした。このスレッドに「再審査」と書いて再度お試しください。続く場合は管理者に連絡してください。'
            : '審査中にエラーが発生しました。時間をおいて、このスレッドに「再審査」と書いて再度お試しください。続く場合は管理者に連絡してください（管理者向け：Render の Logs の「review failed」）。';
      await updateAck(`❌ ${reason}`);
    }
  }

  /**
   * 審査レポート（PDF）を作ってスレッドに添付する。失敗しても審査結果には影響させない。
   * 戻り値は審査ログに残す（attached / off / no_permission / failed）。
   */
  private async attachReport(
    out: ReviewOutput,
    p: { channel: string; rootTs: string; revisionNo: number; target: string },
  ): Promise<'attached' | 'off' | 'no_permission' | 'failed'> {
    const renderer = this.deps.report;
    if (!renderer) return 'off';
    const { slack, logger } = this.deps;
    const createdAt = new Date();
    try {
      const html = buildReportHtml(out, { revisionNo: p.revisionNo, target: p.target, createdAt });
      const pdf = await this.browserLimit(() => renderer.render(html));
      await slack.uploadFile(p.channel, p.rootTs, {
        bytes: pdf,
        filename: reportFilename(createdAt, p.revisionNo),
        title: `薬事チェックレポート（${RISK_LABEL[out.result.overall_risk].label}${p.revisionNo > 1 ? `・第${p.revisionNo}版` : ''}）`,
      });
      return 'attached';
    } catch (e) {
      const code = (e as { data?: { error?: string } }).data?.error;
      if (code === 'missing_scope' || code === 'not_allowed_token_type') {
        logger.warn({ err: code }, 'Slack アプリに files:write の権限がないため、審査レポート（PDF）を添付できません');
        return 'no_permission';
      }
      logger.error({ err: e instanceof Error ? e.message : String(e) }, 'failed to attach report');
      return 'failed';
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

/** 審査対象の説明。Slack に出すときは mrkdwn のエスケープ、レポートには生の値（HTML 側でエスケープ）を使う */
export function describeTarget(r: Pick<ResolvedContext, 'client' | 'product' | 'category' | 'media'>, escape: (s: string) => string = esc): string {
  return [
    `クライアント：${r.client ? escape(r.client.name) : '未指定'}`,
    `商品：${r.product ? escape(r.product.name) : '未指定'}`,
    `商材区分：${r.category ? escape(r.category.name) : '未指定'}${r.category && !isKnownCategory(r.category) ? '（判定保留あり）' : ''}`,
    `媒体：${r.media ? escape(r.media) : '未指定'}`,
  ].join('｜');
}

/** 例: yakuji-report_20261211-1355.pdf（日本時間。再審査は _v2 などを付ける） */
export function reportFilename(d: Date, revisionNo: number): string {
  const stamp = formatJst(d).replace(/[/:]/g, '').replace(' ', '-');
  return `yakuji-report_${stamp}${revisionNo > 1 ? `_v${revisionNo}` : ''}.pdf`;
}
