// DB 行の型（supabase gen types で生成した型に置き換え可能。必要な列のみ定義）

export type RiskLevel = 'high' | 'caution' | 'low' | 'pending';

export type RequestStatus =
  | 'received'
  | 'needs_info'
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'blocked';

export type ReviewTrigger = 'keyword' | 'mention' | 'command' | 'rereview';

export interface ProductCategoryRow {
  code: string;
  name: string;
  description: string | null;
  applicable_rules: string[];
  is_active: boolean;
}

export interface ClientRow {
  id: string;
  name: string;
  slug: string;
  is_active: boolean;
}

export interface ProductRow {
  id: string;
  client_id: string;
  name: string;
  official_name: string | null;
  category_code: string | null;
  regulatory_info: Record<string, unknown>;
  approved_claims: string[];
  prohibited_claims: string[];
  notes: string | null;
  verified_at: string | null;
}

export interface EvidenceRow {
  id: string;
  product_id: string;
  title: string;
  scope: string;
  summary: string | null;
  valid_from: string | null;
  valid_to: string | null;
}

export interface KnowledgeDocumentRow {
  id: string;
  doc_key: string | null;
  doc_type: string;
  title: string;
  issuer: string;
  source_url: string | null;
  effective_from: string | null;
  effective_to: string | null;
  status: 'draft' | 'active' | 'superseded' | 'repealed';
  applies_to_categories: string[];
  anthropic_file_id: string | null;
}

export interface ChannelBindingRow {
  slack_channel_id: string;
  client_id: string | null;
  product_id: string | null;
  category_code: string | null;
  default_media: string | null;
  auto_review_enabled: boolean;
}

export interface ClientRuleRow {
  id: string;
  client_id: string;
  product_id: string | null;
  media: string | null;
  rule_type: string;
  title: string;
  body: string;
  keywords: string[];
  severity: 'high' | 'caution' | 'info';
}

export interface CreativeCaseRow {
  id: string;
  category_code: string | null;
  media: string | null;
  outcome: 'approved' | 'rejected' | 'revised';
  expression_before: string | null;
  expression_after: string | null;
  reason: string | null;
  decided_at: string | null;
}

export interface ReviewRequestRow {
  id: string;
  slack_team_id: string | null;
  slack_channel_id: string;
  slack_thread_ts: string;
  slack_message_ts: string | null;
  requested_by: string;
  trigger: ReviewTrigger;
  client_id: string | null;
  product_id: string | null;
  category_code: string | null;
  media: string | null;
  targets: string[];
  copy_text: string | null;
  extra_context: string | null;
  parent_request_id: string | null;
  revision_no: number;
  status: RequestStatus;
  overall_risk: RiskLevel | null;
  error_message: string | null;
  ack_message_ts: string | null;
  result_message_ts: string | null;
  created_at: string;
}

export interface ReviewAssetRow {
  id: string;
  request_id: string;
  kind: 'image' | 'copy' | 'video' | 'lp' | 'pdf' | 'other';
  slack_file_id: string | null;
  file_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  sha256: string | null;
  storage_path: string | null;
  expires_at: string | null;
  deleted_at: string | null;
}

export interface ReviewFindingRow {
  id: string;
  result_id: string;
  request_id: string;
  seq: number;
  risk: RiskLevel;
  scope: 'expression' | 'overall';
  issue_type: string;
  legal_or_operational: 'legal' | 'operational';
  checkers: string[];
  location: string;
  quoted_text: string | null;
  reason: string;
  consumer_impression: string | null;
  basis: { source: string; citation?: string | null; layer?: string | null }[];
  missing_info: string[];
  suggestions: string[];
  requires_human_review: boolean;
  human_reviewer_roles: string[];
  previous_finding_id: string | null;
  resolution_status: 'new' | 'unresolved' | 'partially_resolved' | 'resolved';
}

export type FeedbackVerdict = 'valid' | 'over_detection' | 'missed' | 'suggestion_adopted' | 'other';

export interface SlackUserRoleRow {
  slack_user_id: string;
  role: 'member' | 'approver' | 'admin';
  client_ids: string[];
}
