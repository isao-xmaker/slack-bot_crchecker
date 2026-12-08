import type { ReviewFindingRow } from '../db/types.js';
import { previousRefs, renderCopy, renderKnowledge, renderMaterial, renderPrecheckHints, renderPreviousFindings, renderRequestInfo } from './context.js';
import { applyGuardrails } from './guardrails.js';
import { emptyUsage, type ContentPart, type Effort, type LlmClient, type LlmResult, type Usage } from './llm.js';
import { CHECKERS, MATERIAL_INSTRUCTIONS, REVIEW_SYSTEM, type CheckerName } from './prompts/checkers.js';
import { PROMPT_VERSION } from './prompts/common.js';
import { INTEGRATOR_INSTRUCTIONS } from './prompts/integrator.js';
import { precheckClientRules } from './precheck.js';
import {
  CheckerOutputSchema,
  IntegratedResultSchema,
  MaterialSchema,
  type CheckerOutput,
  type IntegratedResult,
  type Material,
} from './schema.js';
import type { LawDocument, ReviewInput } from './types.js';

export interface EngineOptions {
  reviewModel: string;
  /** チェッカー・統合の effort。書き起こしは medium 固定 */
  effort?: Effort | undefined;
}

/** 審査で参照した登録資料（review_results.knowledge_refs に記録） */
export interface KnowledgeRef {
  documentId: string;
  fileId: string;
  title: string;
}

export interface EngineOutput {
  result: IntegratedResult;
  material: Material | null;
  checkerOutputs: Partial<Record<CheckerName, CheckerOutput | { error: string }>>;
  /** 前回指摘の参照ID（P1..）→ DB の finding id */
  previousRefMap: Record<string, string>;
  knowledgeRefs: KnowledgeRef[];
  usage: Usage;
  /** 審査に使ったモデル。拒否時のフォールバックで別モデルが応答した場合はそれも併記する */
  model: string;
  promptVersion: string;
  durationMs: number;
}

export type ProgressFn = (stage: string) => Promise<void> | void;

export class ReviewEngine {
  constructor(
    private readonly llm: LlmClient,
    private readonly opts: EngineOptions,
  ) {}

  async run(input: ReviewInput, onProgress: ProgressFn = () => {}): Promise<EngineOutput> {
    const started = Date.now();
    const usage = emptyUsage();
    const servedModels = new Set<string>();
    const record = <T>(res: LlmResult<T>): T => {
      for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += res.usage[k];
      servedModels.add(res.model);
      return res.parsed;
    };
    let usedLawDocuments = false;

    const imageParts: ContentPart[] = input.images.flatMap((img) => [
      { type: 'text', text: `【${img.label}】` } as const,
      { type: 'image', mediaType: img.mimeType, base64: img.base64 } as const,
    ]);
    const lawDocumentParts: ContentPart[] = input.knowledge.lawDocuments.map(toDocumentPart);

    // ① 素材の書き起こし（画像がある場合のみ）
    let material: Material | null = null;
    if (input.images.length > 0) {
      await onProgress('素材を読み取っています');
      material = record(
        await this.llm.structured({
          model: this.opts.reviewModel,
          system: MATERIAL_INSTRUCTIONS,
          content: [...imageParts, { type: 'text', text: renderCopy(input) }],
          schema: MaterialSchema,
          schemaName: 'material_transcription',
          effort: 'medium',
        }),
      );
    }

    // 共通コンテキスト
    const refs = previousRefs(input.previousFindings);
    const hints = precheckClientRules(input.knowledge.clientRules, input.copyText, material);
    const sharedText = [
      renderRequestInfo(input),
      renderCopy(input),
      material ? renderMaterial(material) : '',
      renderKnowledge(input.knowledge),
    ]
      .filter(Boolean)
      .join('\n\n');

    // ② 5つの観点で並列審査
    await onProgress('5つの観点で審査しています');
    const checkerOutputs: EngineOutput['checkerOutputs'] = {};
    const settled = await Promise.allSettled(
      CHECKERS.map(async (spec) => {
        const extra = spec.name === 'expression' ? renderPrecheckHints(hints) : '';
        // 並びは「資料（キャッシュ対象・審査間で共通）→ 画像 → 審査ごとのテキスト」
        const content: ContentPart[] = [
          ...(spec.useLawDocuments ? lawDocumentParts : []),
          ...(spec.needsImages ? imageParts : []),
          { type: 'text', text: [`# 担当観点\n${spec.focus}`, sharedText, extra].filter(Boolean).join('\n\n') },
        ];
        const output = record(
          await this.llm.structured({
            model: this.opts.reviewModel,
            system: REVIEW_SYSTEM,
            content,
            schema: CheckerOutputSchema,
            schemaName: `${spec.name}_checker`,
            effort: this.opts.effort,
          }),
        );
        if (spec.useLawDocuments && lawDocumentParts.length > 0) usedLawDocuments = true;
        return { name: spec.name, output };
      }),
    );
    settled.forEach((s, i) => {
      const name = CHECKERS[i]!.name;
      checkerOutputs[name] = s.status === 'fulfilled' ? s.value.output : { error: String(s.reason instanceof Error ? s.reason.message : s.reason) };
    });
    const succeeded = settled.filter((s) => s.status === 'fulfilled').length;
    if (succeeded === 0) {
      const first = settled[0];
      throw new Error(`すべてのチェッカーが失敗しました: ${first && first.status === 'rejected' ? String(first.reason) : ''}`);
    }

    // ③ 統合
    await onProgress('結果を統合しています');
    const checkerReport = CHECKERS.map((spec) => {
      const out = checkerOutputs[spec.name];
      return `## ${spec.label}（${spec.name}）\n${out ? JSON.stringify(out) : '（結果なし）'}`;
    }).join('\n\n');

    const integrated = await this.llm.structured({
      model: this.opts.reviewModel,
      system: INTEGRATOR_INSTRUCTIONS,
      content: [
        {
          type: 'text',
          text: [
            sharedText,
            renderPreviousFindings(refs),
            `# 各チェッカーの結果\n${checkerReport}`,
            succeeded < CHECKERS.length ? '※ 一部のチェッカーが失敗しています。その観点は確認できていないことを summary に明記すること。' : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      schema: IntegratedResultSchema,
      schemaName: 'integrated_review',
      effort: this.opts.effort,
    });
    const integratedResult = record(integrated);

    // ④ ガードレール
    const categoryKnown = !!input.knowledge.category && input.knowledge.category.code !== 'unknown';
    const result = applyGuardrails(sanitizePreviousRefs(integratedResult, refs), { categoryKnown });

    const previousRefMap: Record<string, string> = {};
    for (const [ref, f] of refs) previousRefMap[ref] = f.id;

    return {
      result,
      material,
      checkerOutputs,
      previousRefMap,
      knowledgeRefs: usedLawDocuments ? input.knowledge.lawDocuments.map((d) => ({ documentId: d.id, fileId: d.fileId, title: d.title })) : [],
      usage,
      model: describeModels(this.opts.reviewModel, servedModels),
      promptVersion: PROMPT_VERSION,
      durationMs: Date.now() - started,
    };
  }
}

/** AI が存在しない参照IDを返した場合は新規扱いにする */
function sanitizePreviousRefs(result: IntegratedResult, refs: Map<string, ReviewFindingRow>): IntegratedResult {
  return {
    ...result,
    findings: result.findings.map((f) =>
      f.previous_ref && !refs.has(f.previous_ref) ? { ...f, previous_ref: null, resolution_status: 'new' as const } : f,
    ),
    previous_findings_status: result.previous_findings_status.filter((p) => refs.has(p.ref)),
  };
}

function toDocumentPart(d: LawDocument): ContentPart {
  const meta = [`発行: ${d.issuer}`, `種別: ${d.docType}`, d.effectiveFrom ? `施行・適用: ${d.effectiveFrom}` : null, '状態: 現行']
    .filter(Boolean)
    .join(' / ');
  return { type: 'document', fileId: d.fileId, title: d.title, context: meta };
}

function describeModels(requested: string, served: Set<string>): string {
  const others = [...served].filter((m) => !m.startsWith(requested));
  return others.length > 0 ? `${requested}（フォールバック: ${others.join(', ')}）` : requested;
}
