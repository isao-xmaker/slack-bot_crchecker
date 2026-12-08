import type { NewFinding, Store } from '../db/repository.js';
import type { ReviewFindingRow, ReviewRequestRow } from '../db/types.js';
import type { AssetStorage } from '../ingest/storage.js';
import { sniffImageType } from '../ingest/fileValidation.js';
import type { EngineOutput, ReviewEngine } from '../review/engine.js';
import type { ImageInput, KnowledgeContext, LawDocument, ReviewInput } from '../review/types.js';
import { errorMessage, UserFacingError } from '../util/errors.js';
import type { Logger } from '../util/logger.js';

/** Slack への通知（Slack 層が実装する） */
export interface ReviewNotifier {
  progress(req: ReviewRequestRow, stage: string): Promise<void>;
  completed(req: ReviewRequestRow, output: EngineOutput, findings: ReviewFindingRow[]): Promise<string | undefined>;
  failed(req: ReviewRequestRow, message: string): Promise<void>;
}

export interface ReviewServiceDeps {
  store: Store;
  storage: AssetStorage;
  engine: ReviewEngine;
  notifier: ReviewNotifier;
  /** 1回の審査に添付する法令・ガイドライン資料の上限 */
  maxLawDocuments: number;
  logger: Logger;
}

export class ReviewService {
  constructor(private readonly deps: ReviewServiceDeps) {}

  async loadKnowledge(req: Pick<ReviewRequestRow, 'client_id' | 'product_id' | 'category_code' | 'media'>): Promise<KnowledgeContext> {
    const { store } = this.deps;
    const product = req.product_id ? await store.getProduct(req.product_id) : null;
    const clientId = req.client_id ?? product?.client_id ?? null;
    const categoryCode = req.category_code ?? product?.category_code ?? null;
    const [client, category, evidence, clientRules, cases, lawRows] = await Promise.all([
      clientId ? store.getClient(clientId) : Promise.resolve(null),
      categoryCode ? store.getCategory(categoryCode) : Promise.resolve(null),
      product ? store.listEvidence(product.id) : Promise.resolve([]),
      clientId ? store.listClientRules(clientId, product?.id ?? null, req.media) : Promise.resolve([]),
      store.listCreativeCases({ categoryCode, clientId, limit: 10 }),
      store.listLawDocuments(categoryCode, this.deps.maxLawDocuments),
    ]);
    const lawDocuments: LawDocument[] = lawRows.map((d) => ({
      id: d.id,
      fileId: d.anthropic_file_id!,
      title: d.title,
      issuer: d.issuer,
      docType: d.doc_type,
      effectiveFrom: d.effective_from,
      sourceUrl: d.source_url,
    }));
    return { category, client, product, evidence, clientRules, cases, lawDocuments };
  }

  async buildInput(req: ReviewRequestRow): Promise<ReviewInput> {
    const { store, storage } = this.deps;
    const assets = await store.listAssets(req.id);
    const images: ImageInput[] = [];
    let n = 0;
    for (const a of assets) {
      if (a.kind !== 'image' || !a.storage_path || a.deleted_at) continue;
      n += 1;
      const bytes = await storage.get(a.storage_path);
      // 保存時の申告ではなく実バイト列で形式を確かめる（取り込み時にも判定済み）
      const mimeType = sniffImageType(bytes);
      if (!mimeType) throw new UserFacingError(`画像${n} の形式を判別できませんでした。PNG / JPEG / WebP / GIF で送り直してください。`);
      images.push({
        assetId: a.id,
        label: `画像${n}${a.file_name ? `: ${a.file_name}` : ''}`,
        mimeType,
        base64: Buffer.from(bytes).toString('base64'),
      });
    }
    const previousFindings = req.parent_request_id ? await store.listFindings(req.parent_request_id) : [];
    return {
      requestId: req.id,
      media: req.media,
      targets: req.targets,
      copyText: req.copy_text,
      extraContext: req.extra_context,
      images,
      knowledge: await this.loadKnowledge(req),
      previousFindings,
    };
  }

  /** 1件の審査依頼を実行する（キューから呼ばれる） */
  async execute(requestId: string): Promise<void> {
    const { store, engine, notifier, logger } = this.deps;
    const req = await store.getRequest(requestId);
    if (!req) {
      logger.warn({ requestId }, 'review request not found');
      return;
    }
    if (req.status === 'completed') return;

    await store.updateRequest(req.id, { status: 'processing', started_at: new Date().toISOString(), error_message: null });
    await store.audit('system', 'review.started', 'review_request', req.id);

    try {
      const input = await this.buildInput(req);
      if (input.images.length === 0 && !(input.copyText && input.copyText.trim().length > 0)) {
        throw new UserFacingError('審査対象の画像・コピーが見つかりませんでした。画像を添付するか、本文にコピーを記載してください。');
      }

      const output = await engine.run(input, (stage) => notifier.progress(req, stage).catch(() => undefined));
      const findings = toFindingRows(output);
      const saved = await store.saveResult(
        {
          request_id: req.id,
          overall_risk: output.result.overall_risk,
          summary: output.result.summary,
          overall_impression: output.result.overall_impression,
          missing_info: output.result.missing_info,
          requires_human_review: output.result.requires_human_review,
          revision_summary: output.result.revision_summary,
          model: output.model,
          prompt_version: output.promptVersion,
          knowledge_refs: output.knowledgeRefs,
          checker_outputs: { material: output.material, checkers: output.checkerOutputs, previous: output.result.previous_findings_status },
          token_usage: output.usage,
          duration_ms: output.durationMs,
        },
        findings,
      );

      const resultTs = await notifier.completed(req, output, saved.findings);
      await store.updateRequest(req.id, {
        status: 'completed',
        overall_risk: output.result.overall_risk,
        completed_at: new Date().toISOString(),
        result_message_ts: resultTs ?? null,
      });
      await store.audit('system', 'review.completed', 'review_request', req.id, {
        overall_risk: output.result.overall_risk,
        findings: saved.findings.length,
        tokens: output.usage.total,
        duration_ms: output.durationMs,
      });
    } catch (e) {
      const userMsg = e instanceof UserFacingError ? e.message : '審査中にエラーが発生しました。時間をおいて再度お試しください。';
      logger.error({ requestId: req.id, err: errorMessage(e) }, 'review failed');
      await store.updateRequest(req.id, { status: 'failed', error_message: errorMessage(e).slice(0, 2000) });
      await store.audit('system', 'review.failed', 'review_request', req.id, { error: errorMessage(e).slice(0, 500) });
      await notifier.failed(req, userMsg).catch(() => undefined);
    }
  }
}

/** エンジン出力を DB 行へ変換（前回指摘IDの対応付けを含む） */
export function toFindingRows(output: EngineOutput): NewFinding[] {
  return output.result.findings.map((f, i) => ({
    seq: i + 1,
    risk: f.risk,
    scope: f.scope,
    issue_type: f.issue_type,
    legal_or_operational: f.legal_or_operational,
    checkers: f.checkers,
    location: f.location,
    quoted_text: f.quoted_text,
    reason: f.reason,
    consumer_impression: f.consumer_impression,
    basis: f.basis,
    missing_info: f.missing_info,
    suggestions: f.suggestions,
    requires_human_review: f.requires_human_review,
    human_reviewer_roles: f.human_reviewer_roles,
    previous_finding_id: f.previous_ref ? (output.previousRefMap[f.previous_ref] ?? null) : null,
    resolution_status: f.previous_ref ? f.resolution_status : 'new',
  }));
}
