import { z } from 'zod';

// Claude の構造化出力（output_config.format）で使うスキーマ。
// 出力の形を一定にするため、すべてのキーを必須にし、任意項目は optional ではなく nullable で表現する。

export const RiskSchema = z.enum(['high', 'caution', 'low', 'pending']);
export type Risk = z.infer<typeof RiskSchema>;

export const IssueTypeSchema = z.enum([
  'legal', // 法令上の懸念
  'misleading', // 誤認のおそれ（優良誤認・有利誤認・全体印象）
  'insufficient_evidence', // 根拠不足
  'client_rule', // クライアントルール違反
  'expression', // 表現上の懸念（法令違反とまでは言えない）
  'operational', // 運用上の懸念（媒体ポリシー等）
  'missing_info', // 判断に必要な情報が不足
]);

export const BasisSchema = z.object({
  source: z.string().describe('根拠の資料名・法令名・ルール名。登録ナレッジにない場合は一般的な名称'),
  citation: z.string().nullable().describe('条項・該当箇所・ページなど。不明なら null'),
  layer: z
    .enum(['law_guideline', 'product_info', 'client_rule', 'case', 'general_knowledge'])
    .describe('law_guideline=添付された法令/ガイドライン資料, product_info=商品情報/エビデンス, client_rule=クライアント独自ルール, case=過去事例, general_knowledge=登録資料で裏付けていない一般知識'),
});

export const FindingSchema = z.object({
  scope: z.enum(['expression', 'overall']).describe('expression=個別表現の問題 / overall=広告全体の印象の問題'),
  location: z.string().describe('該当箇所（例: 画像1 上部メインコピー / 本文コピー2行目 / 画像1 右下の注釈 / 全体）'),
  quoted_text: z.string().nullable().describe('該当表現の原文。ビジュアルのみの場合は null'),
  issue_type: IssueTypeSchema,
  legal_or_operational: z.enum(['legal', 'operational']).describe('法的な問題か、表現上・運用上の懸念か'),
  risk: RiskSchema,
  reason: z.string().describe('なぜ問題になり得るか'),
  consumer_impression: z.string().nullable().describe('一般消費者がどう受け取る可能性があるか'),
  basis: z.array(BasisSchema),
  missing_info: z.array(z.string()).describe('判断に必要だが不足している情報'),
  suggestions: z.array(z.string()).describe('意図を保ちつつリスクを下げる具体的な代替表現・構成案'),
  requires_human_review: z.boolean(),
  human_reviewer_roles: z.array(z.string()).describe('確認が必要な担当（法務 / 薬事 / クライアント担当 など）'),
});
export type Finding = z.infer<typeof FindingSchema>;

// ---------------------------------------------------------------------
// 審査結果（1回の呼び出しで返す）
// ---------------------------------------------------------------------
export const ReviewFindingSchema = FindingSchema.extend({
  previous_ref: z.string().nullable().describe('再審査時、対応する前回指摘の番号（#1 など）。新規なら null'),
  resolution_status: z.enum(['new', 'unresolved', 'partially_resolved']).describe('前回指摘との関係'),
});
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;

export const ImageTextSchema = z.object({
  location: z.string().describe('どの画像のどの位置か（例: 画像1 右下）'),
  text: z.string(),
  prominence: z.enum(['large', 'medium', 'small', 'tiny']).describe('文字の目立ち度合い（注釈の視認性判断に使う）'),
});

export const ReviewResultSchema = z.object({
  image_texts: z
    .array(ImageTextSchema)
    .describe('判断の前に、画像内の文字を小さな注釈・価格・バッジも含めてすべて正確に書き起こす。読めない文字は推測せず「（判読不可）」。画像がなければ空'),
  overall_impression: z.string().describe('広告全体から一般消費者が受ける印象'),
  findings: z.array(ReviewFindingSchema),
  overall_risk: RiskSchema,
  summary: z.string().describe('総評（3〜5文）。担当者がすぐ行動できるよう、主要な問題と対応方針を書く'),
  previous_findings_status: z
    .array(
      z.object({
        ref: z.string().describe('前回指摘の番号（#1 など）'),
        status: z.enum(['resolved', 'partially_resolved', 'unresolved']),
        note: z.string(),
      }),
    )
    .describe('再審査時のみ。前回指摘すべての解消状況。初回は空'),
  revision_summary: z.string().nullable().describe('再審査時のみ：前回からの変化と残課題の要約。初回は null'),
  missing_info: z.array(z.string()),
  requires_human_review: z.boolean(),
});
export type ReviewResult = z.infer<typeof ReviewResultSchema>;
