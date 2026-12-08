import { randomUUID } from 'node:crypto';
import { filterLawDocuments, type FeedbackRow, type NewAsset, type NewCreativeCase, type NewFinding, type NewResult, type NewReviewRequest, type Store } from '../../src/db/repository.js';
import type {
  ChannelBindingRow,
  ClientRow,
  ClientRuleRow,
  CreativeCaseRow,
  EvidenceRow,
  KnowledgeDocumentRow,
  ProductCategoryRow,
  ProductRow,
  RequestStatus,
  ReviewAssetRow,
  ReviewFindingRow,
  ReviewRequestRow,
  SlackUserRoleRow,
} from '../../src/db/types.js';

/** テスト用のインメモリ Store */
export class MemoryStore implements Store {
  events = new Set<string>();
  bindings = new Map<string, ChannelBindingRow>();
  categories: ProductCategoryRow[] = [
    { code: 'cosmetics', name: '化粧品', description: null, applicable_rules: ['医薬品医療機器等法'], is_active: true },
    { code: 'unknown', name: '不明', description: null, applicable_rules: [], is_active: true },
  ];
  clients: ClientRow[] = [];
  products: ProductRow[] = [];
  evidence: EvidenceRow[] = [];
  lawDocuments: KnowledgeDocumentRow[] = [];
  rules: ClientRuleRow[] = [];
  cases: (CreativeCaseRow & Partial<NewCreativeCase>)[] = [];
  requests = new Map<string, ReviewRequestRow>();
  assets: ReviewAssetRow[] = [];
  results: (NewResult & { id: string })[] = [];
  findings: ReviewFindingRow[] = [];
  feedback: FeedbackRow[] = [];
  roles = new Map<string, SlackUserRoleRow>();
  audits: { actor: string; action: string; targetType: string | null; targetId: string | null }[] = [];
  appliedFeedback = new Set<string>();

  async claimEvent(key: string) {
    if (this.events.has(key)) return false;
    this.events.add(key);
    return true;
  }
  async cleanupDedupe() {}
  async getChannelBinding(id: string) {
    return this.bindings.get(id) ?? null;
  }
  async listCategories() {
    return this.categories;
  }
  async getCategory(code: string) {
    return this.categories.find((c) => c.code === code) ?? null;
  }
  async listClients() {
    return this.clients;
  }
  async getClient(id: string) {
    return this.clients.find((c) => c.id === id) ?? null;
  }
  async listProducts(clientId?: string | null) {
    return clientId ? this.products.filter((p) => p.client_id === clientId) : this.products;
  }
  async getProduct(id: string) {
    return this.products.find((p) => p.id === id) ?? null;
  }
  async listEvidence(productId: string) {
    return this.evidence.filter((e) => e.product_id === productId);
  }
  async listClientRules(clientId: string) {
    return this.rules.filter((r) => r.client_id === clientId);
  }
  async listCreativeCases(params: { categoryCode: string | null; clientId: string | null; limit: number }) {
    return this.cases
      .filter((c) => (c.approval_status ?? 'approved') === 'approved')
      .filter((c) => !params.categoryCode || c.category_code === params.categoryCode)
      .filter((c) => (c.client_id ?? null) === null || c.client_id === params.clientId)
      .slice(0, params.limit);
  }
  async listLawDocuments(categoryCode: string | null, limit: number) {
    return filterLawDocuments(this.lawDocuments, categoryCode, limit);
  }
  async createRequest(req: NewReviewRequest) {
    const row: ReviewRequestRow = {
      id: randomUUID(),
      slack_team_id: req.slack_team_id ?? null,
      slack_channel_id: req.slack_channel_id,
      slack_thread_ts: req.slack_thread_ts,
      slack_message_ts: req.slack_message_ts ?? null,
      requested_by: req.requested_by,
      trigger: req.trigger,
      client_id: req.client_id ?? null,
      product_id: req.product_id ?? null,
      category_code: req.category_code ?? null,
      media: req.media ?? null,
      targets: req.targets ?? [],
      copy_text: req.copy_text ?? null,
      extra_context: req.extra_context ?? null,
      parent_request_id: req.parent_request_id ?? null,
      revision_no: req.revision_no ?? 1,
      status: req.status ?? 'received',
      overall_risk: null,
      error_message: null,
      ack_message_ts: null,
      result_message_ts: null,
      created_at: new Date(Date.now() + this.requests.size).toISOString(),
    };
    this.requests.set(row.id, row);
    return row;
  }
  async updateRequest(id: string, patch: Record<string, unknown>) {
    const r = this.requests.get(id);
    if (r) this.requests.set(id, { ...r, ...patch } as ReviewRequestRow);
  }
  async getRequest(id: string) {
    return this.requests.get(id) ?? null;
  }
  async findLatestCompletedInThread(channelId: string, threadTs: string) {
    const rows = [...this.requests.values()]
      .filter((r) => r.slack_channel_id === channelId && r.slack_thread_ts === threadTs && r.status === 'completed')
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return rows[0] ?? null;
  }
  async listRequestsByStatus(statuses: RequestStatus[]) {
    return [...this.requests.values()].filter((r) => statuses.includes(r.status));
  }
  async addAsset(a: NewAsset) {
    const row: ReviewAssetRow = {
      id: randomUUID(),
      request_id: a.request_id,
      kind: a.kind,
      slack_file_id: a.slack_file_id ?? null,
      file_name: a.file_name ?? null,
      mime_type: a.mime_type ?? null,
      size_bytes: a.size_bytes ?? null,
      sha256: a.sha256 ?? null,
      storage_path: a.storage_path ?? null,
      expires_at: a.expires_at ?? null,
      deleted_at: null,
    };
    this.assets.push(row);
    return row;
  }
  async listAssets(requestId: string) {
    return this.assets.filter((a) => a.request_id === requestId);
  }
  async listExpiredAssets(limit: number) {
    const now = new Date().toISOString();
    return this.assets.filter((a) => !a.deleted_at && a.storage_path && a.expires_at && a.expires_at < now).slice(0, limit);
  }
  async markAssetDeleted(id: string) {
    const a = this.assets.find((x) => x.id === id);
    if (a) a.deleted_at = new Date().toISOString();
  }
  async saveResult(result: NewResult, findings: NewFinding[]) {
    const id = randomUUID();
    this.results.push({ ...result, id });
    const rows = findings.map((f) => ({ ...f, id: randomUUID(), result_id: id, request_id: result.request_id }));
    this.findings.push(...rows);
    return { resultId: id, findings: rows };
  }
  async listFindings(requestId: string) {
    return this.findings.filter((f) => f.request_id === requestId).sort((a, b) => a.seq - b.seq);
  }
  async getFinding(id: string) {
    return this.findings.find((f) => f.id === id) ?? null;
  }
  async addFeedback(fb: Omit<FeedbackRow, 'id' | 'approval_status' | 'created_at'>) {
    const id = randomUUID();
    this.feedback.push({ ...fb, id, approval_status: 'pending', created_at: new Date().toISOString() });
    return id;
  }
  async decideFeedback(id: string, decision: 'approved' | 'rejected') {
    const fb = this.feedback.find((f) => f.id === id);
    if (!fb || fb.approval_status !== 'pending') return false;
    fb.approval_status = decision;
    return true;
  }
  async getFeedback(id: string) {
    return this.feedback.find((f) => f.id === id) ?? null;
  }
  async listPendingFeedback(limit: number) {
    return this.feedback.filter((f) => f.approval_status === 'pending').slice(0, limit);
  }
  async markFeedbackApplied(id: string) {
    this.appliedFeedback.add(id);
  }
  async createCreativeCase(c: NewCreativeCase) {
    const id = randomUUID();
    this.cases.push({ ...c, id, decided_at: c.decided_at });
    return id;
  }
  async getUserRole(id: string) {
    return this.roles.get(id) ?? null;
  }
  async audit(actor: string, action: string, targetType: string | null, targetId: string | null) {
    this.audits.push({ actor, action, targetType, targetId });
  }
}
