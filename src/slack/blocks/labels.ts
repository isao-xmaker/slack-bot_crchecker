import type { RiskLevel } from '../../db/types.js';

export const RISK_LABEL: Record<RiskLevel, { emoji: string; label: string }> = {
  high: { emoji: '🔴', label: '高リスク' },
  caution: { emoji: '🟡', label: '要確認' },
  low: { emoji: '🟢', label: '低リスク' },
  pending: { emoji: '⚪', label: '判定保留' },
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

export const VERDICT_LABEL: Record<string, string> = {
  valid: '妥当',
  over_detection: '過剰判定',
  missed: '見逃し',
  suggestion_adopted: '修正案採用',
  other: 'その他',
};

export const DISCLAIMER =
  '⚠️ AIによる一次審査（判断補助）です。「低リスク」は適法性を保証するものではありません。最終判断は権限を持つ担当者が行ってください。';
