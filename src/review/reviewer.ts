import type { Category } from '../knowledge/categories.js';
import { isKnownCategory } from '../knowledge/categories.js';
import { RULE_TYPES, type CaseConfig, type ClientConfig, type ProductConfig, type RuleConfig } from '../knowledge/clientConfig.js';
import type { LawDocument } from '../knowledge/lawLibrary.js';
import { applyGuardrails } from './guardrails.js';
import { emptyUsage, type ContentPart, type Effort, type ImageMediaType, type LlmClient, type Usage } from './llm.js';
import { findKeywordHits } from './precheck.js';
import { PROMPT_VERSION, REVIEW_SYSTEM } from './prompts.js';
import { ReviewResultSchema, type ReviewResult } from './schema.js';

export interface ImageInput {
  label: string; // 例: 「画像1: banner.png」
  mediaType: ImageMediaType;
  base64: string;
}

/** 審査に使うナレッジ（4階層を区別して保持する） */
export interface ReviewContext {
  client: ClientConfig | null;
  product: ProductConfig | null;
  category: Category | null;
  media: string | null;
  /** [client_rule] このクライアント・媒体に適用されるルール */
  rules: RuleConfig[];
  /** [case] このクライアントの事例 */
  cases: CaseConfig[];
  /** [law_guideline] 添付する法令・ガイドライン */
  lawDocuments: LawDocument[];
}

export interface ReviewInput {
  copyText: string | null;
  images: ImageInput[];
  context: ReviewContext;
  /** 再審査時：前回の審査結果（Slack に表示したもの）と、その指摘件数 */
  previous: { text: string; findingCount: number } | null;
}

export interface ReviewOutput {
  result: ReviewResult;
  usage: Usage;
  /** 実際に応答したモデル（拒否時のフォールバックで変わることがある） */
  model: string;
  promptVersion: string;
  durationMs: number;
  lawDocumentKeys: string[];
}

export class Reviewer {
  constructor(
    private readonly llm: LlmClient,
    private readonly opts: { model: string; effort?: Effort | undefined },
  ) {}

  async run(input: ReviewInput): Promise<ReviewOutput> {
    const started = Date.now();
    const ctx = input.context;

    // 並びは「資料（審査間で共通・キャッシュ対象）→ 画像 → 依頼ごとのテキスト」
    const content: ContentPart[] = [
      ...ctx.lawDocuments.map((d) => ({ type: 'document' as const, fileId: d.fileId, title: d.title, context: documentContext(d) })),
      ...input.images.flatMap((img) => [
        { type: 'text' as const, text: `【${img.label}】` },
        { type: 'image' as const, mediaType: img.mediaType, base64: img.base64 },
      ]),
      { type: 'text', text: renderRequest(input) },
    ];

    const res = await this.llm.structured({
      model: this.opts.model,
      system: REVIEW_SYSTEM,
      content,
      schema: ReviewResultSchema,
      schemaName: 'review',
      effort: this.opts.effort,
    });

    const result = applyGuardrails(res.parsed, {
      categoryKnown: isKnownCategory(ctx.category),
      previousFindingCount: input.previous?.findingCount ?? 0,
      rules: ctx.rules,
      copyText: input.copyText,
    });

    return {
      result,
      usage: { ...emptyUsage(), ...res.usage },
      model: res.model,
      promptVersion: PROMPT_VERSION,
      durationMs: Date.now() - started,
      lawDocumentKeys: ctx.lawDocuments.map((d) => d.key),
    };
  }
}

function documentContext(d: LawDocument): string {
  return [`発行: ${d.issuer}`, `種別: ${d.docType}`, d.effectiveFrom ? `施行・適用: ${d.effectiveFrom}` : null, '状態: 現行']
    .filter(Boolean)
    .join(' / ');
}

function section(title: string, body: string): string {
  return `## ${title}\n${body.trim().length > 0 ? body.trim() : '（登録なし）'}`;
}

const OUTCOME_LABEL = { approved: '承認', rejected: '差し戻し', revised: '修正後承認' } as const;

/** 依頼ごとに変わる情報（ユーザーメッセージの末尾に置く） */
export function renderRequest(input: ReviewInput): string {
  const { context: k, copyText } = input;
  const parts: string[] = [];

  parts.push(
    section(
      '審査依頼の情報',
      [
        `- クライアント: ${k.client?.name ?? '（未指定）'}`,
        `- 商品: ${k.product ? `${k.product.name}${k.product.official_name ? `（正式名称: ${k.product.official_name}）` : ''}` : '（未指定）'}`,
        `- 商材区分: ${isKnownCategory(k.category) ? `${k.category.name}（${k.category.code}）` : '不明（区分によって結論が変わる論点は判定保留にすること）'}`,
        `- 主に確認する法令・制度（ヒント）: ${k.category?.applicableRules.join(' / ') || '（未設定）'}`,
        `- 媒体: ${k.media ?? '（未指定）'}`,
        `- 画像: ${input.images.length}枚`,
      ].join('\n'),
    ),
  );

  parts.push(section('投稿本文のコピー（審査対象）', copyText && copyText.length > 0 ? copyText : '（本文コピーなし。画像内テキストのみ）'));

  // [product_info]
  if (k.product) {
    const p = k.product;
    const reg = Object.keys(p.regulatory_info).length > 0 ? JSON.stringify(p.regulatory_info) : '（未登録）';
    parts.push(
      section(
        '[product_info] 商品情報（確認済み）',
        [
          `- 制度上の情報（承認・届出等）: ${reg}`,
          `- 訴求可能範囲: ${p.approved_claims.length > 0 ? p.approved_claims.map((c) => `「${c}」`).join(' ') : '（未登録。訴求可能範囲は未確認として扱うこと）'}`,
          `- 訴求不可（合意済み）: ${p.prohibited_claims.length > 0 ? p.prohibited_claims.map((c) => `「${c}」`).join(' ') : '（登録なし）'}`,
          p.notes ? `- 備考: ${p.notes}` : '',
          `- 確認日: ${p.verified_at ?? '未確認'}`,
        ]
          .filter(Boolean)
          .join('\n'),
      ),
    );
    parts.push(
      section(
        '[product_info] エビデンス資料',
        p.evidence
          .map((e, i) => `${i + 1}. ${e.title}\n   適用範囲: ${e.scope}${e.summary ? `\n   概要: ${e.summary}` : ''}${e.valid_to ? `\n   有効期限: ${e.valid_to}` : ''}`)
          .join('\n'),
      ),
    );
  } else {
    parts.push(section('[product_info] 商品情報', '（商品が特定されていないため、商品情報・エビデンスは参照できない）'));
  }

  // [client_rule]
  parts.push(
    section(
      '[client_rule] クライアント独自ルール（法令ではない。法令上の基準と区別して扱う）',
      k.rules
        .map((r, i) => `${i + 1}. 【${RULE_TYPES[r.type]}／重要度:${r.severity}】${r.title}${r.media ? `（媒体: ${r.media}）` : ''}\n   ${r.body}`)
        .join('\n'),
    ),
  );
  const hints = findKeywordHits(k.rules, copyText ? [{ where: '本文コピー', text: copyText }] : []);
  if (hints.length > 0) {
    parts.push(
      section(
        '事前検出ヒント（キーワード一致。文脈上問題がなければ指摘不要。画像内の文字も同様に確認すること）',
        hints.map((h) => `- 「${h.keyword}」が ${h.where} に含まれる → ルール「${h.rule.title}」`).join('\n'),
      ),
    );
  }

  // [case]
  parts.push(
    section(
      '[case] 過去の表現事例（参考情報。現在も適法とは限らない。法令判断の代替にしない）',
      k.cases
        .map(
          (c, i) =>
            `${i + 1}. ${OUTCOME_LABEL[c.outcome]}${c.decided_at ? `（${c.decided_at}）` : ''}${c.media ? ` 媒体:${c.media}` : ''}\n   修正前: ${c.before ?? '-'}\n   修正後: ${c.after ?? '-'}\n   理由: ${c.reason ?? '-'}`,
        )
        .join('\n'),
    ),
  );

  // [law_guideline]
  parts.push(
    section(
      '[law_guideline] 法令・行政ガイドライン',
      k.lawDocuments.length > 0
        ? [
            '現行として登録された次の資料を、このメッセージの先頭に文書として添付している。根拠として使う場合は資料名（title）と該当箇所を記載すること。',
            ...k.lawDocuments.map((d, i) => `${i + 1}. ${d.title}（${d.issuer}${d.effectiveFrom ? `／施行・適用 ${d.effectiveFrom}` : ''}）`),
          ].join('\n')
        : '登録資料なし。法令上の根拠は一般知識（general_knowledge）として扱い、断定を避けること。',
    ),
  );

  if (input.previous) {
    parts.push(
      section(
        '前回の審査結果（再審査。前回指摘 #1〜#' + input.previous.findingCount + ' の解消状況を判定すること）',
        input.previous.text,
      ),
    );
  }

  return parts.join('\n\n');
}
