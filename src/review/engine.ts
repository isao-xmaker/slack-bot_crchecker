import type { ReviewFindingRow } from '../db/types.js';
import { previousRefs, renderCopy, renderKnowledge, renderMaterial, renderPrecheckHints, renderPreviousFindings, renderRequestInfo } from './context.js';
import { applyGuardrails } from './guardrails.js';
import type { ContentPart, LlmClient, RetrievedChunk, Usage } from './llm.js';
import { CHECKERS, MATERIAL_INSTRUCTIONS, type CheckerName } from './prompts/checkers.js';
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
import type { ReviewInput } from './types.js';

export interface EngineOptions {
  reviewModel: string;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | undefined;
}

export interface EngineOutput {
  result: IntegratedResult;
  material: Material | null;
  checkerOutputs: Partial<Record<CheckerName, CheckerOutput | { error: string }>>;
  /** 前回指摘の参照ID（P1..）→ DB の finding id */
  previousRefMap: Record<string, string>;
  knowledgeRefs: RetrievedChunk[];
  usage: Usage;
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
    const usage: Usage = { input: 0, output: 0, total: 0 };
    const addUsage = (u: Usage) => {
      usage.input += u.input;
      usage.output += u.output;
      usage.total += u.total;
    };
    const knowledgeRefs: RetrievedChunk[] = [];

    const imageParts: ContentPart[] = input.images.flatMap((img) => [
      { type: 'input_text', text: `【${img.label}】` } as const,
      { type: 'input_image', image_url: img.dataUrl, detail: 'high' } as const,
    ]);

    // ① 素材の書き起こし（画像がある場合のみ）
    let material: Material | null = null;
    if (input.images.length > 0) {
      await onProgress('素材を読み取っています');
      const res = await this.llm.structured({
        model: this.opts.reviewModel,
        instructions: MATERIAL_INSTRUCTIONS,
        content: [...imageParts, { type: 'input_text', text: renderCopy(input) }],
        schema: MaterialSchema,
        schemaName: 'material_transcription',
        reasoningEffort: 'low',
      });
      material = res.parsed;
      addUsage(res.usage);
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
        const content: ContentPart[] = [
          ...(spec.needsImages ? imageParts : []),
          { type: 'input_text', text: [sharedText, extra].filter(Boolean).join('\n\n') },
        ];
        const res = await this.llm.structured({
          model: this.opts.reviewModel,
          instructions: spec.instructions,
          content,
          schema: CheckerOutputSchema,
          schemaName: `${spec.name}_checker`,
          fileSearch: spec.useFileSearch ? { vectorStoreIds: input.knowledge.vectorStoreIds } : undefined,
          reasoningEffort: this.opts.reasoningEffort,
        });
        addUsage(res.usage);
        knowledgeRefs.push(...res.retrieved);
        return { name: spec.name, output: res.parsed };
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
      instructions: INTEGRATOR_INSTRUCTIONS,
      content: [
        {
          type: 'input_text',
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
      reasoningEffort: this.opts.reasoningEffort,
    });
    addUsage(integrated.usage);

    // ④ ガードレール
    const categoryKnown = !!input.knowledge.category && input.knowledge.category.code !== 'unknown';
    const result = applyGuardrails(sanitizePreviousRefs(integrated.parsed, refs), { categoryKnown });

    const previousRefMap: Record<string, string> = {};
    for (const [ref, f] of refs) previousRefMap[ref] = f.id;

    return {
      result,
      material,
      checkerOutputs,
      previousRefMap,
      knowledgeRefs: dedupeRefs(knowledgeRefs),
      usage,
      model: this.opts.reviewModel,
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

function dedupeRefs(refs: RetrievedChunk[]): RetrievedChunk[] {
  const seen = new Map<string, RetrievedChunk>();
  for (const r of refs) {
    const key = r.fileId ?? r.filename ?? '';
    const prev = seen.get(key);
    if (!prev || (r.score ?? 0) > (prev.score ?? 0)) seen.set(key, r);
  }
  return [...seen.values()];
}
