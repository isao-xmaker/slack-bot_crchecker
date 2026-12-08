import type { Db } from './client.js';
import { unwrap, unwrapMaybe } from './client.js';
import type {
  ChannelBindingRow,
  ClientRow,
  ClientRuleRow,
  CreativeCaseRow,
  EvidenceRow,
  KnowledgeDocumentRow,
  FeedbackVerdict,
  ProductCategoryRow,
  ProductRow,
  RequestStatus,
  ReviewAssetRow,
  ReviewFindingRow,
  ReviewRequestRow,
  ReviewTrigger,
  RiskLevel,
  SlackUserRoleRow,
} from './types.js';

export interface NewReviewRequest {
  slack_team_id?: string | null;
  slack_channel_id: string;
  slack_thread_ts: string;
  slack_message_ts?: string | null;
  requested_by: string;
  trigger: ReviewTrigger;
  client_id?: string | null;
  product_id?: string | null;
  category_code?: string | null;
  media?: string | null;
  targets?: string[];
  copy_text?: string | null;
  extra_context?: string | null;
  parent_request_id?: string | null;
  revision_no?: number;
  status?: RequestStatus;
}

export interface NewAsset {
  request_id: string;
  kind: ReviewAssetRow['kind'];
  slack_file_id?: string | null;
  file_name?: string | null;
  mime_type?: string | null;
  size_bytes?: number | null;
  sha256?: string | null;
  storage_path?: string | null;
  expires_at?: string | null;
}

export interface NewResult {
  request_id: string;
  overall_risk: RiskLevel;
  summary: string;
  overall_impression: string | null;
  missing_info: string[];
  requires_human_review: boolean;
  revision_summary: string | null;
  model: string;
  prompt_version: string;
  knowledge_refs: unknown;
  checker_outputs: unknown;
  token_usage: unknown;
  duration_ms: number;
}

export interface FeedbackRow {
  id: string;
  request_id: string;
  finding_id: string | null;
  slack_user_id: string;
  verdict: FeedbackVerdict;
  comment: string | null;
  approval_status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

export interface NewCreativeCase {
  client_id: string | null;
  product_id: string | null;
  category_code: string | null;
  media: string | null;
  outcome: 'approved' | 'rejected' | 'revised';
  expression_before: string | null;
  expression_after: string | null;
  reason: string | null;
  decided_by: string;
  decided_at: string;
  approval_status: 'approved';
  source_request_id: string;
}

export type NewFinding = Omit<ReviewFindingRow, 'id' | 'result_id' | 'request_id'>;

/**
 * 永続化の窓口。審査パイプライン・Slack 層はこのインターフェースだけに依存する
 * （テスト時はインメモリ実装に差し替える）。
 */
export interface Store {
  claimEvent(key: string): Promise<boolean>;
  cleanupDedupe(olderThanHours: number): Promise<void>;

  getChannelBinding(channelId: string): Promise<ChannelBindingRow | null>;
  listCategories(): Promise<ProductCategoryRow[]>;
  getCategory(code: string): Promise<ProductCategoryRow | null>;
  listClients(): Promise<ClientRow[]>;
  getClient(id: string): Promise<ClientRow | null>;
  listProducts(clientId?: string | null): Promise<ProductRow[]>;
  getProduct(id: string): Promise<ProductRow | null>;
  listEvidence(productId: string): Promise<EvidenceRow[]>;
  listClientRules(clientId: string, productId: string | null, media: string | null): Promise<ClientRuleRow[]>;
  listCreativeCases(params: { categoryCode: string | null; clientId: string | null; limit: number }): Promise<CreativeCaseRow[]>;
  /** 審査に添付する法令・ガイドライン（現行かつ Files API に登録済み。区分の指定がない資料は全区分に適用） */
  listLawDocuments(categoryCode: string | null, limit: number): Promise<KnowledgeDocumentRow[]>;

  createRequest(req: NewReviewRequest): Promise<ReviewRequestRow>;
  updateRequest(id: string, patch: Partial<ReviewRequestRow> & Record<string, unknown>): Promise<void>;
  getRequest(id: string): Promise<ReviewRequestRow | null>;
  findLatestCompletedInThread(channelId: string, threadTs: string): Promise<ReviewRequestRow | null>;
  listRequestsByStatus(statuses: RequestStatus[], limit: number): Promise<ReviewRequestRow[]>;

  addAsset(asset: NewAsset): Promise<ReviewAssetRow>;
  listAssets(requestId: string): Promise<ReviewAssetRow[]>;
  listExpiredAssets(limit: number): Promise<ReviewAssetRow[]>;
  markAssetDeleted(id: string): Promise<void>;

  saveResult(result: NewResult, findings: NewFinding[]): Promise<{ resultId: string; findings: ReviewFindingRow[] }>;
  listFindings(requestId: string): Promise<ReviewFindingRow[]>;
  getFinding(id: string): Promise<ReviewFindingRow | null>;

  addFeedback(fb: {
    request_id: string;
    finding_id: string | null;
    slack_user_id: string;
    verdict: FeedbackVerdict;
    comment: string | null;
  }): Promise<string>;
  decideFeedback(id: string, decision: 'approved' | 'rejected', approver: string): Promise<boolean>;
  getFeedback(id: string): Promise<FeedbackRow | null>;
  listPendingFeedback(limit: number): Promise<FeedbackRow[]>;
  markFeedbackApplied(id: string): Promise<void>;
  createCreativeCase(c: NewCreativeCase): Promise<string>;

  getUserRole(slackUserId: string): Promise<SlackUserRoleRow | null>;
  audit(actor: string, action: string, targetType: string | null, targetId: string | null, details?: Record<string, unknown>): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PostgREST のフィルタ式に埋め込む値は UUID 形式に限定する */
function assertUuid(v: string): string {
  if (!UUID_RE.test(v)) throw new Error(`invalid uuid: ${v}`);
  return v;
}

export class SupabaseStore implements Store {
  constructor(private readonly db: Db) {}

  async claimEvent(key: string): Promise<boolean> {
    const { error } = await this.db.from('slack_event_dedupe').insert({ dedupe_key: key });
    if (!error) return true;
    // 23505 = unique_violation → 既に処理済み
    if ((error as { code?: string }).code === '23505') return false;
    throw new Error(`[db] claimEvent: ${error.message}`);
  }

  async cleanupDedupe(olderThanHours: number): Promise<void> {
    const cutoff = new Date(Date.now() - olderThanHours * 3600_000).toISOString();
    const { error } = await this.db.from('slack_event_dedupe').delete().lt('received_at', cutoff);
    if (error) throw new Error(`[db] cleanupDedupe: ${error.message}`);
  }

  async getChannelBinding(channelId: string) {
    return unwrapMaybe(
      await this.db.from('channel_bindings').select('*').eq('slack_channel_id', channelId).maybeSingle<ChannelBindingRow>(),
      'getChannelBinding',
    );
  }

  async listCategories() {
    return unwrap(
      await this.db.from('product_categories').select('*').eq('is_active', true).order('sort_order').returns<ProductCategoryRow[]>(),
      'listCategories',
    );
  }

  async getCategory(code: string) {
    return unwrapMaybe(
      await this.db.from('product_categories').select('*').eq('code', code).maybeSingle<ProductCategoryRow>(),
      'getCategory',
    );
  }

  async listClients() {
    return unwrap(
      await this.db.from('clients').select('*').eq('is_active', true).order('name').returns<ClientRow[]>(),
      'listClients',
    );
  }

  async getClient(id: string) {
    return unwrapMaybe(await this.db.from('clients').select('*').eq('id', id).maybeSingle<ClientRow>(), 'getClient');
  }

  async listProducts(clientId?: string | null) {
    let q = this.db.from('products').select('*').eq('is_active', true).order('name');
    if (clientId) q = q.eq('client_id', clientId);
    return unwrap(await q.returns<ProductRow[]>(), 'listProducts');
  }

  async getProduct(id: string) {
    return unwrapMaybe(await this.db.from('products').select('*').eq('id', id).maybeSingle<ProductRow>(), 'getProduct');
  }

  async listEvidence(productId: string) {
    return unwrap(
      await this.db.from('evidence_documents').select('*').eq('product_id', productId).returns<EvidenceRow[]>(),
      'listEvidence',
    );
  }

  async listClientRules(clientId: string, productId: string | null, media: string | null) {
    const rows = unwrap(
      await this.db.from('client_rules').select('*').eq('client_id', clientId).eq('status', 'active').returns<ClientRuleRow[]>(),
      'listClientRules',
    );
    // 商品・媒体が一致するもの、または商品・媒体を限定しない共通ルールを返す
    return rows.filter(
      (r) => (r.product_id === null || r.product_id === productId) && (r.media === null || r.media === media),
    );
  }

  async listCreativeCases(params: { categoryCode: string | null; clientId: string | null; limit: number }) {
    let q = this.db
      .from('creative_cases')
      .select('*')
      .eq('approval_status', 'approved')
      .order('decided_at', { ascending: false, nullsFirst: false })
      .limit(params.limit);
    if (params.categoryCode) q = q.eq('category_code', params.categoryCode);
    // 他クライアントの事例（未公開の表現を含み得る）をプロンプトに混ぜない。
    // 同じクライアントの事例と、クライアントに紐づかない共通事例だけを使う
    q = params.clientId
      ? q.or(`client_id.eq.${assertUuid(params.clientId)},client_id.is.null`)
      : q.is('client_id', null);
    return unwrap(await q.returns<CreativeCaseRow[]>(), 'listCreativeCases');
  }

  async listLawDocuments(categoryCode: string | null, limit: number) {
    const rows = unwrap(
      await this.db
        .from('knowledge_documents')
        .select('id, doc_key, doc_type, title, issuer, source_url, effective_from, effective_to, status, applies_to_categories, anthropic_file_id')
        .eq('status', 'active')
        .not('anthropic_file_id', 'is', null)
        .order('effective_from', { ascending: false, nullsFirst: false })
        .returns<KnowledgeDocumentRow[]>(),
      'listLawDocuments',
    );
    return filterLawDocuments(rows, categoryCode, limit);
  }

  async createRequest(req: NewReviewRequest) {
    return unwrap(
      await this.db.from('review_requests').insert(req).select('*').single<ReviewRequestRow>(),
      'createRequest',
    );
  }

  async updateRequest(id: string, patch: Record<string, unknown>) {
    const { error } = await this.db.from('review_requests').update(patch).eq('id', id);
    if (error) throw new Error(`[db] updateRequest: ${error.message}`);
  }

  async getRequest(id: string) {
    return unwrapMaybe(
      await this.db.from('review_requests').select('*').eq('id', id).maybeSingle<ReviewRequestRow>(),
      'getRequest',
    );
  }

  async findLatestCompletedInThread(channelId: string, threadTs: string) {
    return unwrapMaybe(
      await this.db
        .from('review_requests')
        .select('*')
        .eq('slack_channel_id', channelId)
        .eq('slack_thread_ts', threadTs)
        .eq('status', 'completed')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle<ReviewRequestRow>(),
      'findLatestCompletedInThread',
    );
  }

  async listRequestsByStatus(statuses: RequestStatus[], limit: number) {
    return unwrap(
      await this.db
        .from('review_requests')
        .select('*')
        .in('status', statuses)
        .order('created_at')
        .limit(limit)
        .returns<ReviewRequestRow[]>(),
      'listRequestsByStatus',
    );
  }

  async addAsset(asset: NewAsset) {
    return unwrap(await this.db.from('review_assets').insert(asset).select('*').single<ReviewAssetRow>(), 'addAsset');
  }

  async listAssets(requestId: string) {
    return unwrap(
      await this.db.from('review_assets').select('*').eq('request_id', requestId).order('created_at').returns<ReviewAssetRow[]>(),
      'listAssets',
    );
  }

  async listExpiredAssets(limit: number) {
    return unwrap(
      await this.db
        .from('review_assets')
        .select('*')
        .is('deleted_at', null)
        .not('storage_path', 'is', null)
        .lt('expires_at', new Date().toISOString())
        .limit(limit)
        .returns<ReviewAssetRow[]>(),
      'listExpiredAssets',
    );
  }

  async markAssetDeleted(id: string) {
    const { error } = await this.db.from('review_assets').update({ deleted_at: new Date().toISOString() }).eq('id', id);
    if (error) throw new Error(`[db] markAssetDeleted: ${error.message}`);
  }

  async saveResult(result: NewResult, findings: NewFinding[]) {
    const saved = unwrap(
      await this.db.from('review_results').insert(result).select('id').single<{ id: string }>(),
      'saveResult',
    );
    if (findings.length === 0) return { resultId: saved.id, findings: [] };
    const rows = findings.map((f) => ({ ...f, result_id: saved.id, request_id: result.request_id }));
    const inserted = unwrap(
      await this.db.from('review_findings').insert(rows).select('*').order('seq').returns<ReviewFindingRow[]>(),
      'saveFindings',
    );
    return { resultId: saved.id, findings: inserted };
  }

  async listFindings(requestId: string) {
    return unwrap(
      await this.db.from('review_findings').select('*').eq('request_id', requestId).order('seq').returns<ReviewFindingRow[]>(),
      'listFindings',
    );
  }

  async getFinding(id: string) {
    return unwrapMaybe(
      await this.db.from('review_findings').select('*').eq('id', id).maybeSingle<ReviewFindingRow>(),
      'getFinding',
    );
  }

  async addFeedback(fb: {
    request_id: string;
    finding_id: string | null;
    slack_user_id: string;
    verdict: FeedbackVerdict;
    comment: string | null;
  }) {
    const row = unwrap(
      await this.db.from('review_feedback').insert(fb).select('id').single<{ id: string }>(),
      'addFeedback',
    );
    return row.id;
  }

  async decideFeedback(id: string, decision: 'approved' | 'rejected', approver: string) {
    // pending のものだけを更新（二重承認の防止）
    const rows = unwrap(
      await this.db
        .from('review_feedback')
        .update({ approval_status: decision, approved_by: approver, approved_at: new Date().toISOString() })
        .eq('id', id)
        .eq('approval_status', 'pending')
        .select('id')
        .returns<{ id: string }[]>(),
      'decideFeedback',
    );
    return rows.length > 0;
  }

  async getFeedback(id: string) {
    return unwrapMaybe(
      await this.db.from('review_feedback').select('*').eq('id', id).maybeSingle<FeedbackRow>(),
      'getFeedback',
    );
  }

  async listPendingFeedback(limit: number) {
    return unwrap(
      await this.db
        .from('review_feedback')
        .select('*')
        .eq('approval_status', 'pending')
        .order('created_at')
        .limit(limit)
        .returns<FeedbackRow[]>(),
      'listPendingFeedback',
    );
  }

  async markFeedbackApplied(id: string) {
    const { error } = await this.db
      .from('review_feedback')
      .update({ applied_to_knowledge_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw new Error(`[db] markFeedbackApplied: ${error.message}`);
  }

  async createCreativeCase(c: NewCreativeCase) {
    const row = unwrap(
      await this.db.from('creative_cases').insert(c).select('id').single<{ id: string }>(),
      'createCreativeCase',
    );
    return row.id;
  }

  async getUserRole(slackUserId: string) {
    return unwrapMaybe(
      await this.db.from('slack_user_roles').select('*').eq('slack_user_id', slackUserId).maybeSingle<SlackUserRoleRow>(),
      'getUserRole',
    );
  }

  async audit(actor: string, action: string, targetType: string | null, targetId: string | null, details: Record<string, unknown> = {}) {
    const { error } = await this.db
      .from('audit_logs')
      .insert({ actor, action, target_type: targetType, target_id: targetId, details });
    // 監査ログの失敗で本処理は止めない（ただし必ずログに残す）
    if (error) console.error(`[audit] failed to write audit log: ${error.message}`, { action, targetType, targetId });
  }
}

/** 現行・登録済みで、商材区分に適用される資料を返す（区分不明のときは全資料を候補にする） */
export function filterLawDocuments(rows: KnowledgeDocumentRow[], categoryCode: string | null, limit: number): KnowledgeDocumentRow[] {
  const today = new Date().toISOString().slice(0, 10);
  return rows
    .filter((r) => r.status === 'active' && !!r.anthropic_file_id)
    .filter((r) => !r.effective_to || r.effective_to >= today)
    .filter(
      (r) =>
        r.applies_to_categories.length === 0 ||
        !categoryCode ||
        categoryCode === 'unknown' ||
        r.applies_to_categories.includes(categoryCode),
    )
    .slice(0, limit);
}
