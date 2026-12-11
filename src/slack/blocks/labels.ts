import type { Handling, Risk } from '../../review/schema.js';

/** short は件数表示用、label は見出し用 */
export const RISK_LABEL: Record<Risk, { emoji: string; short: string; label: string }> = {
  high: { emoji: '🔴', short: '高', label: 'リスク高' },
  caution: { emoji: '🟡', short: '中', label: 'リスク中' },
  low: { emoji: '🟢', short: '低', label: 'リスク低' },
  pending: { emoji: '⚪', short: '保留', label: '判定保留' },
};

/** 対応の分担 */
export const HANDLING_LABEL: Record<Handling, { emoji: string; label: string }> = {
  revise: { emoji: '✏️', label: '修正を推奨' },
  client_decision: { emoji: '🤝', label: 'クライアント判断' },
  reference: { emoji: '📝', label: '参考（任意）' },
};

/** 言い換え案の種類 */
export const REWRITE_LABEL: Record<'safe' | 'bold', { emoji: string; label: string }> = {
  safe: { emoji: '🛡', label: '守り' },
  bold: { emoji: '⚔️', label: '攻め' },
};

export const ISSUE_TYPE_LABEL: Record<string, string> = {
  legal: '法令上の懸念',
  misleading: '誤認のおそれ',
  insufficient_evidence: '根拠不足',
  client_rule: 'クライアントルール違反',
  expression: '表現上の懸念',
  operational: '運用上の懸念',
  missing_info: '情報不足',
};

export const LAYER_LABEL: Record<string, string> = {
  law_guideline: '法令・ガイドライン',
  product_info: '商品情報',
  client_rule: 'クライアントルール',
  case: '過去事例',
  general_knowledge: '一般知識（登録資料で未確認）',
};

export const RESOLUTION_LABEL: Record<string, string> = {
  new: '🆕 新規',
  unresolved: '↩️ 未解消',
  partially_resolved: '◐ 一部解消',
  resolved: '✅ 解消',
};

export const VERDICT_LABEL = {
  valid: '妥当',
  over_detection: '過剰判定',
  suggestion_adopted: '修正案を採用',
} as const;
export type Verdict = keyof typeof VERDICT_LABEL;

export const DISCLAIMER =
  '⚠️ AIによる一次審査（判断補助）です。「リスク低」は適法性を保証するものではありません。出稿の最終判断はクライアント（広告主）と権限を持つ担当者が行ってください。';
