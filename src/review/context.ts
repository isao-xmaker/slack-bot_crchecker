import type { ReviewFindingRow } from '../db/types.js';
import type { Material } from './schema.js';
import type { KnowledgeContext, ReviewInput } from './types.js';

const RULE_TYPE_LABEL: Record<string, string> = {
  prohibited_expression: '禁止表現',
  recommended_expression: '推奨表現',
  required_annotation: '必須注釈',
  notation: '表記ルール',
  media_rule: '媒体ルール',
  agreed_decision: '合意済みの運用判断',
  other: 'その他',
};

const OUTCOME_LABEL = { approved: '承認', rejected: '差し戻し', revised: '修正後承認' } as const;

function section(title: string, body: string): string {
  return `## ${title}\n${body.trim().length > 0 ? body.trim() : '（登録なし）'}`;
}

/** 審査依頼の基本情報 */
export function renderRequestInfo(input: ReviewInput): string {
  const k = input.knowledge;
  const lines = [
    `- クライアント: ${k.client?.name ?? '（未指定）'}`,
    `- 商品: ${k.product ? `${k.product.name}${k.product.official_name ? `（正式名称: ${k.product.official_name}）` : ''}` : '（未指定）'}`,
    `- 商材区分: ${k.category && k.category.code !== 'unknown' ? `${k.category.name}（${k.category.code}）` : '不明（区分によって結論が変わる論点は判定保留にすること）'}`,
    `- 主に確認する法令・制度（ヒント）: ${k.category?.applicable_rules.join(' / ') || '（未設定）'}`,
    `- 媒体: ${input.media ?? '（未指定）'}`,
    `- 審査対象: ${input.targets.length > 0 ? input.targets.join(', ') : '画像＋コピー'}`,
  ];
  if (input.extraContext) lines.push(`- 依頼者からの補足: ${input.extraContext}`);
  return section('審査依頼の情報', lines.join('\n'));
}

/** 4階層のナレッジのうち DB 管理分（商品情報・クライアントルール・事例） */
export function renderKnowledge(k: KnowledgeContext): string {
  const parts: string[] = [];

  // 8.2 商材・商品情報
  if (k.product) {
    const p = k.product;
    const reg = Object.keys(p.regulatory_info).length > 0 ? JSON.stringify(p.regulatory_info, null, 0) : '（未登録）';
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
        k.evidence
          .map(
            (e, i) =>
              `${i + 1}. ${e.title}\n   適用範囲: ${e.scope}${e.summary ? `\n   概要: ${e.summary}` : ''}${e.valid_to ? `\n   有効期限: ${e.valid_to}` : ''}`,
          )
          .join('\n'),
      ),
    );
  } else {
    parts.push(section('[product_info] 商品情報', '（商品が特定されていないため、商品情報・エビデンスは参照できない）'));
  }

  // 8.3 クライアント独自ルール
  parts.push(
    section(
      '[client_rule] クライアント独自ルール（法令ではない。法令上の基準と区別して扱う）',
      k.clientRules
        .map(
          (r, i) =>
            `${i + 1}. 【${RULE_TYPE_LABEL[r.rule_type] ?? r.rule_type}／重要度:${r.severity}】${r.title}${r.media ? `（媒体: ${r.media}）` : ''}\n   ${r.body}`,
        )
        .join('\n'),
    ),
  );

  // 8.4 表現事例
  parts.push(
    section(
      '[case] 過去の表現事例（参考情報。現在も適法とは限らない。法令判断の代替にしない）',
      k.cases
        .map(
          (c, i) =>
            `${i + 1}. ${OUTCOME_LABEL[c.outcome]}${c.decided_at ? `（${c.decided_at}）` : ''}${c.media ? ` 媒体:${c.media}` : ''}\n   修正前: ${c.expression_before ?? '-'}\n   修正後: ${c.expression_after ?? '-'}\n   理由: ${c.reason ?? '-'}`,
        )
        .join('\n'),
    ),
  );

  // 8.1 法令・ガイドライン
  parts.push(
    section(
      '[law_guideline] 法令・行政ガイドライン',
      k.lawDocuments.length > 0
        ? [
            '現行として登録された次の資料を、法令・エビデンスの確認時に文書として添付する。根拠として使う場合は資料名（title）と該当箇所を記載すること。',
            ...k.lawDocuments.map((d, i) => `${i + 1}. ${d.title}（${d.issuer}${d.effectiveFrom ? `／施行・適用 ${d.effectiveFrom}` : ''}）`),
          ].join('\n')
        : '登録資料なし。法令上の根拠は一般知識（general_knowledge）として扱い、断定を避けること。',
    ),
  );

  return parts.join('\n\n');
}

export function renderCopy(input: ReviewInput): string {
  return section('投稿本文のコピー（審査対象）', input.copyText && input.copyText.length > 0 ? input.copyText : '（本文コピーなし。画像内テキストのみ）');
}

export function renderMaterial(m: Material): string {
  const assets = m.assets
    .map((a) => {
      const texts = a.texts.map((t) => `   - [${t.position}/${t.role}/${t.prominence}] ${t.text}`).join('\n');
      const visuals = a.visual_elements.map((v) => `   - ${v}`).join('\n');
      return `### ${a.label}\n- 画像内テキスト:\n${texts || '   （なし）'}\n- 視覚要素:\n${visuals || '   （なし）'}\n- 概要: ${a.overall_description}`;
    })
    .join('\n\n');
  return section(
    '素材の書き起こし（事実の記録）',
    `${assets}\n\n- 広告一式の訴求: ${m.ad_copy_summary}\n- 主な主張: ${m.inferred_main_claims.join(' / ')}`,
  );
}

export function renderPrecheckHints(hints: string[]): string {
  if (hints.length === 0) return '';
  return section('事前検出ヒント（キーワード一致。文脈上問題がなければ指摘不要）', hints.map((h) => `- ${h}`).join('\n'));
}

/** 再審査用：前回指摘に P1, P2... の参照IDを振って提示する */
export function previousRefs(findings: ReviewFindingRow[]): Map<string, ReviewFindingRow> {
  const map = new Map<string, ReviewFindingRow>();
  findings.forEach((f, i) => map.set(`P${i + 1}`, f));
  return map;
}

export function renderPreviousFindings(refs: Map<string, ReviewFindingRow>): string {
  if (refs.size === 0) return '';
  const body = [...refs.entries()]
    .map(
      ([ref, f]) =>
        `- ${ref}【${f.risk}】${f.location}${f.quoted_text ? `「${f.quoted_text}」` : ''}: ${f.reason}${f.suggestions.length > 0 ? `\n  当時の修正案: ${f.suggestions.join(' / ')}` : ''}`,
    )
    .join('\n');
  return section('前回の指摘（再審査。各指摘の解消状況を判定すること）', body);
}
