import type { RuleConfig } from '../knowledge/clientConfig.js';
import { findKeywordHits, normalize } from './precheck.js';
import type { Handling, ReviewFinding, ReviewResult, Rewrite, Risk } from './schema.js';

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
  /** 再審査時の前回指摘の件数（#1〜#n）。初回は 0 */
  previousFindingCount: number;
  /** クライアント独自ルール（禁止表現のキーワード検出に使う） */
  rules: RuleConfig[];
  copyText: string | null;
  /** コピー以外に禁止キーワードを探すテキスト（動画のナレーション、LP の本文） */
  extraTexts?: { where: string; text: string }[];
}

/**
 * AI の審査結果に対して、運用上必ず守るべきルールを適用する。
 * - 禁止表現のキーワードがあるのに AI が指摘していなければ、指摘を追加する
 * - 商材区分が不明なら推測で審査しない → 総合は判定保留（high は残す）
 * - 根拠が一般知識だけの指摘は、その旨を明記して人の確認を必須にする
 * - high / pending / 法的論点があれば人の確認を必須にする
 * - 対応の分担を整える（high は修正推奨、クライアント判断には判断してほしいことを必ず添える）
 * - 言い換え案・全体リライト案にクライアントの禁止キーワードが残っていれば、その旨を明記する
 * - 再審査で存在しない前回指摘番号を返した場合は新規扱いにする
 */
export function applyGuardrails(raw: ReviewResult, ctx: GuardrailContext): ReviewResult {
  const result = sanitizePreviousRefs(raw, ctx.previousFindingCount);
  const withKeywords = [...result.findings, ...missedProhibitedExpressions(result, ctx)];
  const prohibited = ctx.rules.filter((r) => r.type === 'prohibited_expression');
  const findings = withKeywords.map((f) => {
    const onlyGeneral = f.basis.length === 0 || f.basis.every((b) => b.layer === 'general_knowledge');
    const needsHuman =
      f.requires_human_review || f.risk === 'high' || f.risk === 'pending' || (f.legal_or_operational === 'legal' && onlyGeneral);
    const roles = needsHuman && f.human_reviewer_roles.length === 0 ? ['薬事・法務担当'] : f.human_reviewer_roles;
    return {
      ...f,
      ...normalizeHandling(f),
      rewrites: f.rewrites.map((w) => flagProhibitedInRewrite(w, prohibited)),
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
    overall_rewrite: flagProhibitedInOverallRewrite(result.overall_rewrite, prohibited),
    overall_risk: overall,
    findings: sortFindings(findings),
    missing_info: [...new Set(missing)],
    requires_human_review: requiresHuman,
  };
}

/**
 * 対応の分担を整える。
 * - high は修正を推奨（クライアント判断や参考扱いにしない）
 * - pending は参考扱いにしない（不足情報をクライアントに確認する）
 * - クライアント判断なのに判断してほしいことが空なら、不足情報か定型文で補う
 */
export function normalizeHandling(
  f: Pick<ReviewFinding, 'risk' | 'handling' | 'client_decision_point' | 'missing_info'>,
): Pick<ReviewFinding, 'handling' | 'client_decision_point'> {
  let handling: Handling = f.handling;
  if (f.risk === 'high') handling = 'revise';
  else if (f.risk === 'pending' && handling === 'reference') handling = 'client_decision';

  let point = f.client_decision_point?.trim() || null;
  if (handling === 'client_decision' && !point) {
    point =
      f.missing_info.length > 0
        ? `次の情報をご確認ください：${f.missing_info.join('／')}`
        : 'この表現をそのまま使うか、修正案に差し替えるかをご判断ください';
  }
  if (handling === 'reference') point = null;
  return { handling, client_decision_point: point };
}

const ORDER: Record<Risk, number> = { high: 0, pending: 1, caution: 2, low: 3 };

export function sortFindings<T extends { risk: Risk; scope: string }>(findings: T[]): T[] {
  return [...findings].sort((a, b) => ORDER[a.risk] - ORDER[b.risk] || (a.scope === b.scope ? 0 : a.scope === 'overall' ? 1 : -1));
}

/** 前回指摘の番号は #1〜#n だけを有効にする */
function sanitizePreviousRefs(result: ReviewResult, count: number): ReviewResult {
  const valid = (ref: string | null) => {
    const m = ref ? /^#?(\d+)$/.exec(ref.trim()) : null;
    return m && Number(m[1]) >= 1 && Number(m[1]) <= count ? `#${Number(m[1])}` : null;
  };
  return {
    ...result,
    findings: result.findings.map((f) => {
      if (!f.previous_ref) return f;
      const ref = valid(f.previous_ref);
      return ref ? { ...f, previous_ref: ref } : { ...f, previous_ref: null, resolution_status: 'new' as const };
    }),
    previous_findings_status: result.previous_findings_status.flatMap((p) => {
      const ref = valid(p.ref);
      return ref ? [{ ...p, ref }] : [];
    }),
  };
}

const SEVERITY_TO_RISK: Record<RuleConfig['severity'], Risk> = { high: 'high', caution: 'caution', info: 'low' };

const AFTER_ORDER: Record<Rewrite['risk_after'], number> = { low: 0, caution: 1, high: 2 };

/**
 * 言い換え案にクライアントの禁止キーワードが含まれていたら、使う条件にその旨を足し、
 * 対応後のリスクの見込みをルールの重さまで引き上げる（AI の言い換えで禁止表現を勧めないため）。
 */
function flagProhibitedInRewrite(w: Rewrite, prohibited: RuleConfig[]): Rewrite {
  const hits = findKeywordHits(prohibited, [{ where: 'rewrite', text: w.text }]);
  if (hits.length === 0) return w;
  let riskAfter = w.risk_after;
  for (const h of hits) {
    const r = SEVERITY_TO_RISK[h.rule.severity] as Rewrite['risk_after'];
    if (AFTER_ORDER[r] > AFTER_ORDER[riskAfter]) riskAfter = r;
  }
  const words = [...new Set(hits.map((h) => `「${h.keyword}」`))].join('');
  const warning = `クライアントの禁止キーワード${words}を含みます（ルール「${[...new Set(hits.map((h) => h.rule.title))].join('」「')}」）`;
  return { ...w, risk_after: riskAfter, note: w.note ? `${w.note}／${warning}` : warning };
}

/** 全体リライト案に禁止キーワードが残っていれば、末尾に注意書きを足す */
function flagProhibitedInOverallRewrite(text: string | null, prohibited: RuleConfig[]): string | null {
  if (!text) return text;
  const hits = findKeywordHits(prohibited, [{ where: 'overall_rewrite', text }]);
  if (hits.length === 0) return text;
  const words = [...new Set(hits.map((h) => `「${h.keyword}」`))].join('');
  return `${text}\n【注意】クライアントの禁止キーワード${words}が残っています。使う前に修正してください。`;
}

/**
 * 禁止表現（type=prohibited_expression）のキーワードがコピーや画像内文字にあるのに、
 * AI の指摘に含まれていない場合は、キーワード一致による指摘を追加する。
 * 必須注釈などのキーワードは「確認のきっかけ」なので、ここでは扱わない（プロンプトのヒントのみ）。
 */
function missedProhibitedExpressions(result: ReviewResult, ctx: GuardrailContext): ReviewFinding[] {
  const sources = [
    ...(ctx.copyText ? [{ where: '本文コピー', text: ctx.copyText }] : []),
    ...result.image_texts.map((t) => ({ where: t.location, text: t.text })),
    ...(ctx.extraTexts ?? []),
  ];
  const prohibited = ctx.rules.filter((r) => r.type === 'prohibited_expression');
  const covered = normalize(result.findings.map((f) => `${f.quoted_text ?? ''} ${f.reason} ${f.basis.map((b) => b.source).join(' ')}`).join(' '));
  const added = new Set<string>();
  const out: ReviewFinding[] = [];
  for (const hit of findKeywordHits(prohibited, sources)) {
    if (covered.includes(normalize(hit.keyword)) || added.has(hit.keyword)) continue;
    added.add(hit.keyword);
    out.push({
      scope: 'expression',
      location: hit.where,
      quoted_text: excerpt(hit.text, hit.keyword),
      issue_type: 'client_rule',
      legal_or_operational: 'operational',
      risk: SEVERITY_TO_RISK[hit.rule.severity],
      reason: `クライアント独自ルール「${hit.rule.title}」の禁止キーワード「${hit.keyword}」が含まれています（キーワード一致による自動検出。文脈上問題がないかを確認してください）。`,
      consumer_impression: null,
      basis: [{ source: hit.rule.title, citation: null, layer: 'client_rule' }],
      missing_info: [],
      rewrites: [],
      suggestions: [],
      handling: hit.rule.severity === 'high' ? 'revise' : 'client_decision',
      client_decision_point: `「${hit.keyword}」をこの文脈で使ってよいか（クライアントルール「${hit.rule.title}」）`,
      if_kept: null,
      requires_human_review: true,
      human_reviewer_roles: ['クライアント担当'],
      previous_ref: null,
      resolution_status: 'new',
    });
  }
  return out;
}

/** 長いテキスト（LP の本文など）は、キーワードの前後だけを引用する */
export function excerpt(text: string, keyword: string, max = 160): string {
  if (text.length <= max) return text;
  const flat = text.normalize('NFKC').toLowerCase();
  const i = flat.indexOf(keyword.normalize('NFKC').toLowerCase());
  if (i < 0) return `${text.slice(0, max)}…`;
  const from = Math.max(0, i - Math.floor((max - keyword.length) / 2));
  const to = Math.min(text.length, from + max);
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}
