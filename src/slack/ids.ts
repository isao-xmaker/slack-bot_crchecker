/** Block Kit の action_id / callback_id */
export const IDS = {
  command: '/check-creative',

  requestModal: 'review_request_modal',
  feedbackModal: 'review_feedback_modal',

  // モーダルの block_id / action_id
  product: 'product',
  client: 'client',
  category: 'category',
  media: 'media',
  targets: 'targets',
  copy: 'copy',
  extra: 'extra',
  files: 'files',
  comment: 'comment',

  // ボタン・メニュー
  openRequestModal: 'open_request_modal',
  proceedWithoutCategory: 'proceed_without_category',
  findingFeedback: 'finding_feedback',
  reportMissed: 'report_missed',
  feedbackApprove: 'feedback_approve',
  feedbackReject: 'feedback_reject',
} as const;

export const MEDIA_OPTIONS = [
  'Meta（Facebook/Instagram）',
  'Google（検索/ディスプレイ/YouTube）',
  'Yahoo!広告',
  'TikTok',
  'LINE',
  'X（旧Twitter）',
  '記事LP・LP',
  'その他',
] as const;

export const TARGET_OPTIONS = [
  { value: 'banner', label: 'バナー・静止画' },
  { value: 'copy', label: '広告コピー・見出し・CTA' },
  { value: 'set', label: '複数素材の組み合わせ' },
] as const;
