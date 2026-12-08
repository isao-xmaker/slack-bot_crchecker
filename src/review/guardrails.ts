import type { Risk } from './schema.js';
import type { IntegratedResult } from './schema.js';

const SEVERITY: Record<Exclude<Risk, 'pending'>, number> = { low: 0, caution: 1, high: 2 };

/**
 * 総合リスクを機械的に決める（AI の総合判定より慎重な側に倒す）。
 *   high があれば high
 *   それ以外で pending があれば pending（判定保留）
 *   それ以外は caution / low の最大
 *   指摘なしは low
 */
export function computeOverallRisk(findingRisks: Risk[], modelOverall: Risk): Risk {
  if (findingRisks.includes('high') || modelOverall === 'high') return 'high';
  if (findingRisks.includes('pending') || modelOverall === 'pending') return 'pending';
  const levels = [...findingRisks, modelOverall].filter((r): r is Exclude<Risk, 'pending'> => r !== 'pending');
  const max = levels.reduce((acc, r) => (SEVERITY[r] > SEVERITY[acc] ? r : acc), 'low' as Exclude<Risk, 'pending'>);
  return max;
}

export interface GuardrailContext {
  categoryKnown: boolean;
}

/**
 * AI の統合結果に対して、運用上必ず守るべきルールを適用する。
 * - 商材区分が不明なら推測で審査しない → 総合は判定保留（high は残す）
 * - 根拠が一般知識だけの指摘は、その旨を明記して人の確認を必須にする
 * - high / pending / 法的論点があれば人の確認を必須にする
 */
export function applyGuardrails(result: IntegratedResult, ctx: GuardrailContext): IntegratedResult {
  const findings = result.findings.map((f) => {
    const onlyGeneral = f.basis.length === 0 || f.basis.every((b) => b.layer === 'general_knowledge');
    const needsHuman =
      f.requires_human_review || f.risk === 'high' || f.risk === 'pending' || (f.legal_or_operational === 'legal' && onlyGeneral);
    const roles = needsHuman && f.human_reviewer_roles.length === 0 ? ['薬事・法務担当'] : f.human_reviewer_roles;
    return {
      ...f,
      requires_human_review: needsHuman,
      human_reviewer_roles: roles,
      reason:
        onlyGeneral && f.legal_or_operational === 'legal' && !f.reason.includes('登録ナレッジでの裏付けなし')
          ? `${f.reason}（※登録ナレッジでの裏付けなし。根拠資料での確認が必要）`
          : f.reason,
    };
  });

  let overall = computeOverallRisk(
    findings.map((f) => f.risk),
    result.overall_risk,
  );
  const missing = [...result.missing_info];

  if (!ctx.categoryKnown) {
    if (overall !== 'high') overall = 'pending';
    if (!missing.some((m) => m.includes('商材区分'))) missing.unshift('商材区分（健康食品／機能性表示食品／化粧品／医薬部外品 など）');
  }

  const requiresHuman =
    result.requires_human_review ||
    overall === 'high' ||
    overall === 'pending' ||
    findings.some((f) => f.requires_human_review);

  return {
    ...result,
    overall_risk: overall,
    findings: sortFindings(findings),
    missing_info: [...new Set(missing)],
    requires_human_review: requiresHuman,
  };
}

const ORDER: Record<Risk, number> = { high: 0, pending: 1, caution: 2, low: 3 };

export function sortFindings<T extends { risk: Risk; scope: string }>(findings: T[]): T[] {
  return [...findings].sort((a, b) => ORDER[a.risk] - ORDER[b.risk] || (a.scope === b.scope ? 0 : a.scope === 'overall' ? 1 : -1));
}
