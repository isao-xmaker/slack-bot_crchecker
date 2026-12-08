import type { FeedbackRow, Store } from '../db/repository.js';

export type DecisionResult =
  | { ok: true; applied: 'creative_case' | 'none'; feedback: FeedbackRow }
  | { ok: false; reason: string };

/**
 * 責任者によるフィードバックの承認・却下。
 * 承認されたものだけをナレッジ（表現事例）に反映する。AI の判断を自動で正解データにはしない。
 */
export async function decideFeedback(
  store: Store,
  feedbackId: string,
  decision: 'approved' | 'rejected',
  approverId: string,
): Promise<DecisionResult> {
  const role = await store.getUserRole(approverId);
  if (!role || (role.role !== 'approver' && role.role !== 'admin')) {
    return { ok: false, reason: 'フィードバックの承認は責任者（approver / admin）のみ行えます。' };
  }

  const fb = await store.getFeedback(feedbackId);
  if (!fb) return { ok: false, reason: 'フィードバックが見つかりません。' };
  if (fb.slack_user_id === approverId && role.role !== 'admin') {
    return { ok: false, reason: '自分が送ったフィードバックは承認できません（admin を除く）。' };
  }

  const req = await store.getRequest(fb.request_id);
  if (req && role.client_ids.length > 0 && req.client_id && !role.client_ids.includes(req.client_id)) {
    return { ok: false, reason: 'このクライアントのフィードバックを承認する権限がありません。' };
  }

  const changed = await store.decideFeedback(feedbackId, decision, approverId);
  if (!changed) return { ok: false, reason: 'このフィードバックはすでに処理済みです。' };
  await store.audit(approverId, `feedback.${decision}`, 'review_feedback', feedbackId, { verdict: fb.verdict });

  if (decision === 'rejected') return { ok: true, applied: 'none', feedback: fb };

  // ナレッジ（表現事例）への反映
  const finding = fb.finding_id ? await store.getFinding(fb.finding_id) : null;
  if (!req || !finding || !finding.quoted_text) {
    // 見逃し報告など、表現が特定できないものは人が client_rules / creative_cases に登録する
    return { ok: true, applied: 'none', feedback: fb };
  }

  const common = {
    client_id: req.client_id,
    product_id: req.product_id,
    category_code: req.category_code,
    media: req.media,
    decided_by: approverId,
    decided_at: new Date().toISOString().slice(0, 10),
    approval_status: 'approved' as const,
    source_request_id: req.id,
  };

  let caseId: string | null = null;
  if (fb.verdict === 'suggestion_adopted') {
    caseId = await store.createCreativeCase({
      ...common,
      outcome: 'revised',
      expression_before: finding.quoted_text,
      expression_after: fb.comment ?? finding.suggestions[0] ?? null,
      reason: finding.reason,
    });
  } else if (fb.verdict === 'valid') {
    caseId = await store.createCreativeCase({
      ...common,
      outcome: 'rejected',
      expression_before: finding.quoted_text,
      expression_after: null,
      reason: finding.reason,
    });
  } else if (fb.verdict === 'over_detection') {
    caseId = await store.createCreativeCase({
      ...common,
      outcome: 'approved',
      expression_before: finding.quoted_text,
      expression_after: null,
      reason: `AIの指摘は過剰と判断（責任者承認）。${fb.comment ?? ''}`.trim(),
    });
  }

  if (caseId) {
    await store.markFeedbackApplied(feedbackId);
    await store.audit(approverId, 'knowledge.case_created', 'creative_cases', caseId, { from_feedback: feedbackId });
    return { ok: true, applied: 'creative_case', feedback: fb };
  }
  return { ok: true, applied: 'none', feedback: fb };
}
