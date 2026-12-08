import { beforeEach, describe, expect, it } from 'vitest';
import { decideFeedback } from '../src/jobs/feedbackService.js';
import { MemoryStore } from './helpers/memoryStore.js';

async function setup() {
  const store = new MemoryStore();
  store.roles.set('UAPP', { slack_user_id: 'UAPP', role: 'approver', client_ids: [] });
  store.roles.set('UMEM', { slack_user_id: 'UMEM', role: 'member', client_ids: [] });
  const req = await store.createRequest({ slack_channel_id: 'C', slack_thread_ts: '1', requested_by: 'U1', trigger: 'keyword', client_id: 'client-1', category_code: 'cosmetics' });
  const { findings } = await store.saveResult(
    { request_id: req.id } as never,
    [
      {
        seq: 1, risk: 'high', scope: 'expression', issue_type: 'legal', legal_or_operational: 'legal', checkers: [],
        location: '見出し', quoted_text: 'シミが消える', reason: '承認効能外', consumer_impression: null, basis: [],
        missing_info: [], suggestions: ['シミ・そばかすを防ぐ'], requires_human_review: true, human_reviewer_roles: [],
        previous_finding_id: null, resolution_status: 'new',
      },
    ],
  );
  return { store, req, finding: findings[0]! };
}

describe('decideFeedback', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it('責任者以外は承認できない', async () => {
    const id = await ctx.store.addFeedback({ request_id: ctx.req.id, finding_id: ctx.finding.id, slack_user_id: 'U1', verdict: 'valid', comment: null });
    const r = await decideFeedback(ctx.store, id, 'approved', 'UMEM');
    expect(r.ok).toBe(false);
    expect(ctx.store.cases).toHaveLength(0);
  });

  it('自分のフィードバックは承認できない', async () => {
    const id = await ctx.store.addFeedback({ request_id: ctx.req.id, finding_id: ctx.finding.id, slack_user_id: 'UAPP', verdict: 'valid', comment: null });
    expect((await decideFeedback(ctx.store, id, 'approved', 'UAPP')).ok).toBe(false);
  });

  it('担当クライアント外のフィードバックは承認できない', async () => {
    ctx.store.roles.set('UAPP', { slack_user_id: 'UAPP', role: 'approver', client_ids: ['other-client'] });
    const id = await ctx.store.addFeedback({ request_id: ctx.req.id, finding_id: ctx.finding.id, slack_user_id: 'U1', verdict: 'valid', comment: null });
    expect((await decideFeedback(ctx.store, id, 'approved', 'UAPP')).ok).toBe(false);
  });

  it('修正案採用が承認されると、修正前後の表現事例としてナレッジに反映される', async () => {
    const id = await ctx.store.addFeedback({ request_id: ctx.req.id, finding_id: ctx.finding.id, slack_user_id: 'U1', verdict: 'suggestion_adopted', comment: null });
    const r = await decideFeedback(ctx.store, id, 'approved', 'UAPP');
    expect(r).toMatchObject({ ok: true, applied: 'creative_case' });
    expect(ctx.store.cases[0]).toMatchObject({
      outcome: 'revised',
      expression_before: 'シミが消える',
      expression_after: 'シミ・そばかすを防ぐ',
      approval_status: 'approved',
      category_code: 'cosmetics',
    });
    expect(ctx.store.appliedFeedback.has(id)).toBe(true);
  });

  it('過剰判定が承認されると「問題なし」の事例として残る', async () => {
    const id = await ctx.store.addFeedback({ request_id: ctx.req.id, finding_id: ctx.finding.id, slack_user_id: 'U1', verdict: 'over_detection', comment: '承認効能の範囲内' });
    await decideFeedback(ctx.store, id, 'approved', 'UAPP');
    expect(ctx.store.cases[0]).toMatchObject({ outcome: 'approved' });
    expect(ctx.store.cases[0]!.reason).toContain('承認効能の範囲内');
  });

  it('却下・二重承認ではナレッジに反映しない', async () => {
    const id = await ctx.store.addFeedback({ request_id: ctx.req.id, finding_id: ctx.finding.id, slack_user_id: 'U1', verdict: 'valid', comment: null });
    expect(await decideFeedback(ctx.store, id, 'rejected', 'UAPP')).toMatchObject({ ok: true, applied: 'none' });
    expect((await decideFeedback(ctx.store, id, 'approved', 'UAPP')).ok).toBe(false);
    expect(ctx.store.cases).toHaveLength(0);
  });
});
