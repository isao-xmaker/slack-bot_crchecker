import { z } from 'zod';

// Claude の構造化出力（output_config.format）で使うスキーマ。
// 出力の形を一定にするため、すべてのキーを必須にする（optional は使わない）。
//
// 任意の文章項目は、AI に送るスキーマ（ReviewOutputSchema）では「該当しなければ空文字」の string にし、
// 受け取った後に null へ変換して、プログラム内では nullable（ReviewResultSchema）として扱う。
// nullable（anyOf）は Claude API 側の文法の大きさを急に増やし、項目が増えると
// 「The compiled grammar is too large」で依頼そのものが 400 になるため、AI に送るスキーマには使わない。

// high=リスク高 / caution=リスク中 / low=リスク低 / pending=判定保留（値は過去のログと揃えるため変えない）
export const RiskSchema = z.enum(['high', 'caution', 'low', 'pending']);
export type Risk = z.infer<typeof RiskSchema>;

/** 指摘への対応の分担。代理店として、クライアント（広告主）に判断を委ねる部分を明示する */
export const HandlingSchema = z.enum(['revise', 'client_decision', 'reference']);
export type Handling = z.infer<typeof HandlingSchema>;

export const IssueTypeSchema = z.enum([
  'legal', // 法令上の懸念
  'misleading', // 誤認のおそれ（優良誤認・有利誤認・全体印象）
  'insufficient_evidence', // 根拠不足
  'client_rule', // クライアントルール違反
  'expression', // 表現上の懸念（法令違反とまでは言えない）
  'operational', // 運用上の懸念（媒体ポリシー等）
  'missing_info', // 判断に必要な情報が不足
]);

/**
 * 審査結果のスキーマ一式を作る。opt は任意の文章項目の型（AI に送る版は string、プログラム内の版は nullable）。
 * 説明文は AI に送る版でだけ使われる。
 */
function buildSchemas<O extends z.ZodType>(opt: (description: string) => O) {
  const BasisSchema = z.object({
    source: z.string().describe('根拠の資料名・法令名・ルール名。登録ナレッジにない場合は一般的な名称'),
    citation: opt('条項・該当箇所・ページなど。不明なら空'),
    layer: z
      .enum(['law_guideline', 'product_info', 'client_rule', 'case', 'general_knowledge'])
      .describe('law_guideline=添付された法令/ガイドライン資料, product_info=商品情報/エビデンス, client_rule=クライアント独自ルール, case=過去事例, general_knowledge=登録資料で裏付けていない一般知識'),
  });

  /** 言い換え案。守り（リスクを十分に下げる）と攻め（訴求力を残しつつ下げる） */
  const RewriteSchema = z.object({
    style: z.enum(['safe', 'bold']).describe('safe=守りの表現（リスクを十分に下げる）/ bold=攻めの表現（訴求力をできるだけ残しつつリスクを下げる）'),
    text: z.string().describe('差し替える表現（そのまま使える文言）'),
    risk_after: z.enum(['high', 'caution', 'low']).describe('この表現に差し替えた場合に見込まれるリスク'),
    note: opt('使う条件（「根拠資料を確認できる場合のみ」など）。なければ空'),
  });

  const FindingSchema = z.object({
    scope: z.enum(['expression', 'overall']).describe('expression=個別表現の問題 / overall=広告全体の印象の問題'),
    location: z.string().describe('該当箇所（例: 画像1 上部メインコピー / 本文コピー2行目 / 画像1 右下の注釈 / 全体）'),
    quoted_text: opt('該当表現の原文。ビジュアルのみの場合は空'),
    issue_type: IssueTypeSchema,
    legal_or_operational: z.enum(['legal', 'operational']).describe('法的な問題か、表現上・運用上の懸念か'),
    risk: RiskSchema,
    reason: z.string().describe('なぜ問題になり得るか'),
    consumer_impression: opt('一般消費者がどう受け取る可能性があるか'),
    basis: z.array(BasisSchema),
    missing_info: z.array(z.string()).describe('判断に必要だが不足している情報'),
    rewrites: z
      .array(RewriteSchema)
      .describe('言い換え案。文言の問題なら原則として safe と bold を1つずつ。ビジュアル・構成だけの問題など、言い換えで対応しないものは空'),
    suggestions: z
      .array(z.string())
      .describe('言い換え以外の対応（注釈の追加、根拠資料の確認、配置・文字の大きさの変更、構成の見直しなど）'),
    handling: HandlingSchema.describe(
      '対応の分担。revise=修正を推奨（このまま出稿しないほうがよい）/ client_decision=リスクと選択肢を示し、採否はクライアントが判断 / reference=参考情報（対応は任意）',
    ),
    client_decision_point: opt(
      'handling=client_decision のとき、クライアントに判断・確認してほしいことを1文で（例: 「満足度98%」の調査概要を注釈で示せるか）。それ以外は空',
    ),
    if_kept: opt(
      '修正せずに使う場合に想定されるリスクの程度と、使うなら満たしたい条件（注釈の追加・根拠資料の保管など）。クライアントの判断材料。該当しなければ空',
    ),
    requires_human_review: z.boolean(),
    human_reviewer_roles: z.array(z.string()).describe('確認が必要な担当（法務 / 薬事 / クライアント担当 など）'),
  });

  const ReviewFindingSchema = FindingSchema.extend({
    previous_ref: opt('再審査時、対応する前回指摘の番号（#1 など）。新規なら空'),
    resolution_status: z.enum(['new', 'unresolved', 'partially_resolved']).describe('前回指摘との関係'),
  });

  const ReviewResultSchema = z.object({
    image_texts: z
      .array(ImageTextSchema)
      .describe('判断の前に、画像内の文字を小さな注釈・価格・バッジも含めてすべて正確に書き起こす。読めない文字は推測せず「（判読不可）」。画像がなければ空'),
    overall_impression: z.string().describe('広告全体から一般消費者が受ける印象'),
    findings: z.array(ReviewFindingSchema),
    overall_risk: RiskSchema,
    overall_rewrite: opt(
      '全体リライト案：広告の文言全体（画像内の文字・本文コピー。注釈を含む）を、指摘を反映して守り寄りに書き直したもの。1行に1要素で改行区切り。直す必要のない行もそのまま含める。書き直す文言がなければ空',
    ),
    summary: z.string().describe('総評（3〜5文）。修正を推奨する点と、クライアントの判断に委ねる点を分けて、担当者がすぐ行動できるように書く'),
    previous_findings_status: z
      .array(
        z.object({
          ref: z.string().describe('前回指摘の番号（#1 など）'),
          status: z.enum(['resolved', 'partially_resolved', 'unresolved']),
          note: z.string(),
        }),
      )
      .describe('再審査時のみ。前回指摘すべての解消状況。初回は空'),
    revision_summary: opt('再審査時のみ：前回からの変化と残課題の要約。初回は空'),
    missing_info: z.array(z.string()),
    requires_human_review: z.boolean(),
  });

  return { FindingSchema, RewriteSchema, ReviewFindingSchema, ReviewResultSchema };
}

export const ImageTextSchema = z.object({
  location: z.string().describe('どの画像のどの位置か（例: 画像1 右下）'),
  text: z.string(),
  prominence: z.enum(['large', 'medium', 'small', 'tiny']).describe('文字の目立ち度合い（注釈の視認性判断に使う）'),
});

/** プログラム内で扱う形（任意の文章項目は null になりうる） */
const domain = buildSchemas((d) => z.string().nullable().describe(d));
export const ReviewResultSchema = domain.ReviewResultSchema;
export type Rewrite = z.infer<typeof domain.RewriteSchema>;
export type Finding = z.infer<typeof domain.FindingSchema>;
export type ReviewFinding = z.infer<typeof domain.ReviewFindingSchema>;
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

/** AI に送る形（任意の文章項目は「該当しなければ空文字」の string。anyOf を含まない） */
export const ReviewOutputSchema = buildSchemas((d) => z.string().describe(`${d}（空のときは空文字 ""）`)).ReviewResultSchema;
export type ReviewOutput = z.infer<typeof ReviewOutputSchema>;

/** 空文字（空白だけを含む）を null にする */
function orNull(s: string | null): string | null {
  return s == null || s.trim() === '' ? null : s;
}

/** AI の応答（空文字）をプログラム内の形（null）に変える */
export function fromReviewOutput(o: ReviewOutput): ReviewResult {
  return {
    ...o,
    findings: o.findings.map((f) => ({
      ...f,
      quoted_text: orNull(f.quoted_text),
      consumer_impression: orNull(f.consumer_impression),
      client_decision_point: orNull(f.client_decision_point),
      if_kept: orNull(f.if_kept),
      previous_ref: orNull(f.previous_ref),
      basis: f.basis.map((b) => ({ ...b, citation: orNull(b.citation) })),
      rewrites: f.rewrites.map((r) => ({ ...r, note: orNull(r.note) })),
    })),
    overall_rewrite: orNull(o.overall_rewrite),
    revision_summary: orNull(o.revision_summary),
  };
}

/** プログラム内の形を AI の応答の形に戻す（テストのモックで使う） */
export function toReviewOutput(r: ReviewResult): ReviewOutput {
  return {
    ...r,
    findings: r.findings.map((f) => ({
      ...f,
      quoted_text: f.quoted_text ?? '',
      consumer_impression: f.consumer_impression ?? '',
      client_decision_point: f.client_decision_point ?? '',
      if_kept: f.if_kept ?? '',
      previous_ref: f.previous_ref ?? '',
      basis: f.basis.map((b) => ({ ...b, citation: b.citation ?? '' })),
      rewrites: f.rewrites.map((r2) => ({ ...r2, note: r2.note ?? '' })),
    })),
    overall_rewrite: r.overall_rewrite ?? '',
    revision_summary: r.revision_summary ?? '',
  };
}
